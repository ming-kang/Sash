import { onScopeDispose, type Ref, ref, watch } from "vue";

export function useDebouncedString(
  source: Readonly<Ref<string>>,
  delayMs = 100,
): Readonly<Ref<string>> {
  const debounced = ref(source.value);
  let timer: ReturnType<typeof setTimeout> | null = null;

  function cancel(): void {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
  }

  watch(source, (next) => {
    cancel();
    if (!next.trim()) {
      debounced.value = next;
      return;
    }
    timer = setTimeout(() => {
      timer = null;
      debounced.value = next;
    }, delayMs);
  });

  onScopeDispose(cancel);
  return debounced;
}
