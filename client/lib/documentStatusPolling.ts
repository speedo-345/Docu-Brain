function isNotFoundError(error: unknown): boolean {
  const status = (error as { response?: { status?: number } } | null | undefined)?.response?.status;
  return status === 404;
}

export function pollDocumentStatus<T extends { status: string }>(
  request: (signal: AbortSignal) => Promise<T>,
  onStatus: (status: T) => void,
  onError: (error: unknown) => void,
) {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;

  async function poll() {
    try {
      const status = await request(controller.signal);
      if (controller.signal.aborted) return;
      onStatus(status);
      if (['ready', 'failed', 'deleting'].includes(status.status)) return;
    } catch (error) {
      if (controller.signal.aborted) return;
      onError(error);
      if (isNotFoundError(error)) return;
    }
    timer = setTimeout(poll, 3000);
  }

  void poll();
  return () => {
    controller.abort();
    clearTimeout(timer);
  };
}
