import type { IncomingMessage, ServerResponse } from "node:http";
import { apiErrorBody } from "../contracts.js";
import { isControlMutation, isControlRequestAuthorized } from "./auth.js";
import type { DaemonContext } from "./context.js";
import { errorToHttp } from "./errors.js";
import {
  daemonTargetOf,
  type JsonObject,
  parseJsonObjectBody,
  sendError,
  sendJson,
} from "./http.js";
import {
  createRouteMatcher,
  type DaemonRequest,
  type RouteDef,
  type RouteResponse,
} from "./router.js";

export const JSON_BODY_LIMIT_DEFAULT = 1024 * 1024;

function writeJsonResponse(res: ServerResponse, method: string, response: RouteResponse): void {
  if (response.after) {
    const after = response.after;
    let ran = false;
    const run = (): void => {
      if (ran) return;
      ran = true;
      after();
    };
    res.once("finish", run);
    res.once("close", run);
  }
  if (response.json !== undefined) {
    const body = JSON.stringify(response.json);
    res.writeHead(response.status, {
      "Content-Type": "application/json; charset=utf-8",
      "Content-Length": Buffer.byteLength(body),
      "Cache-Control": "no-store",
    });
    res.end(method === "HEAD" ? undefined : body);
    return;
  }
  if (response.location !== undefined) {
    res.writeHead(response.status, {
      Location: response.location,
      "Cache-Control": "no-store",
    });
    res.end();
    return;
  }
  res.writeHead(response.status, { "Cache-Control": "no-store" });
  res.end();
}

function sendMethodNotAllowed(res: ServerResponse, allow: readonly string[]): void {
  const body = JSON.stringify(apiErrorBody("http", "Method Not Allowed"));
  res.writeHead(405, {
    Allow: allow.join(", "),
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(body),
    "Cache-Control": "no-store",
  });
  res.end(body);
}

function handleError(
  error: unknown,
  method: string,
  routePathname: string,
  res: ServerResponse,
): void {
  if (res.destroyed) return;
  if (res.headersSent) {
    res.destroy();
    return;
  }
  const mapping = errorToHttp(error);
  if (mapping.status >= 500) {
    console.error(`[sashd] unhandled error in ${method} ${routePathname}:`, error);
  }
  sendError(res, mapping.status, mapping.code, mapping.message, mapping.presentation);
}

function invokeJsonRoute(
  ctx: DaemonContext,
  def: RouteDef,
  params: Record<string, string | undefined>,
  req: IncomingMessage,
  res: ServerResponse,
  method: string,
  precomputedAuth: boolean | undefined,
): void {
  const target = daemonTargetOf(req);
  const handler = def.handler;
  if (!handler) {
    handleError(
      new Error(`Route has no handler: ${method} ${target.routePathname}`),
      method,
      target.routePathname,
      res,
    );
    return;
  }

  let authorized = precomputedAuth;
  let abortController: AbortController | undefined;
  let disconnect: (() => void) | undefined;
  let bodyPromise: Promise<JsonObject> | undefined;

  const cleanup = (): void => {
    if (disconnect) {
      res.removeListener("close", disconnect);
      disconnect = undefined;
    }
  };

  const daemonRequest: DaemonRequest = {
    get authorized(): boolean {
      if (authorized === undefined) {
        authorized = isControlRequestAuthorized(
          req,
          ctx.settings.committed().daemonSecret,
          req.daemonHost,
        );
      }
      return authorized;
    },
    method,
    originalPathname: target.originalPathname,
    routePathname: target.routePathname,
    params,
    search: target.search,
    searchParams: target.searchParams,
    raw: req,
    get signal(): AbortSignal {
      if (!abortController) {
        abortController = new AbortController();
        disconnect = () => abortController?.abort();
        res.once("close", disconnect);
        if (res.destroyed) disconnect();
      }
      return abortController.signal;
    },
    target,
    readJson: async () => {
      if (!bodyPromise) {
        bodyPromise = parseJsonObjectBody(req, def.bodyLimit ?? JSON_BODY_LIMIT_DEFAULT);
      }
      const body = await bodyPromise;
      if (isControlMutation(method)) ctx.gate.assertMutable();
      return body;
    },
  };

  try {
    if (isControlMutation(method)) ctx.gate.assertMutable();
    const result = handler(ctx, daemonRequest);
    if (result instanceof Promise) {
      result.then(
        (response) => {
          cleanup();
          if (!res.destroyed && !res.headersSent) writeJsonResponse(res, method, response);
        },
        (error) => {
          cleanup();
          handleError(error, method, target.routePathname, res);
        },
      );
      return;
    }
    cleanup();
    if (!res.destroyed && !res.headersSent) writeJsonResponse(res, method, result);
  } catch (error) {
    cleanup();
    handleError(error, method, target.routePathname, res);
  }
}

export function createDaemonDispatcher(
  ctx: DaemonContext,
  routes: readonly RouteDef[],
): (req: IncomingMessage, res: ServerResponse) => void {
  const match = createRouteMatcher(routes);

  return (req, res) => {
    const method = req.method?.toUpperCase() ?? "GET";
    const target = daemonTargetOf(req);
    const matched = match(method, target.routePathname);
    const mutation = isControlMutation(method);
    const requiresAuth = matched.kind === "matched" ? matched.route.auth !== "public" : mutation;

    let authorized: boolean | undefined;
    if (requiresAuth) {
      authorized = isControlRequestAuthorized(
        req,
        ctx.settings.committed().daemonSecret,
        req.daemonHost,
      );
      if (!authorized) {
        sendJson(res, 401, apiErrorBody("unauthorized", "Unauthorized control request"));
        return;
      }
    }

    if (mutation && ctx.gate.isClosing) {
      sendJson(res, 503, apiErrorBody("shutting_down", "Sash is shutting down"));
      return;
    }

    if (matched.kind === "methodNotAllowed") {
      sendMethodNotAllowed(res, matched.allow);
      return;
    }

    if (matched.kind === "notFound") {
      sendError(res, 404, "not_found", `Not found: ${method} ${target.routePathname}`);
      return;
    }

    const { route, params } = matched;
    if (route.raw) {
      try {
        if (mutation) ctx.gate.assertMutable();
        const rawResult = route.raw(ctx, req, res, target);
        if (rawResult instanceof Promise) {
          rawResult.catch((error) => handleError(error, method, target.routePathname, res));
        }
      } catch (error) {
        handleError(error, method, target.routePathname, res);
      }
      return;
    }

    invokeJsonRoute(ctx, route, params, req, res, method, authorized);
  };
}
