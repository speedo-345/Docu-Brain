export function isRejectedSessionError(error: unknown): boolean {
  const status = (error as { response?: { status?: number } } | null | undefined)?.response?.status;
  return status === 401 || status === 403;
}

export async function resolveInitialSessionRoute(options: {
  token: string | null;
  getDocuments: () => Promise<Array<{ _id: string; filename: string }>>;
  clearSession: () => void;
}): Promise<{ status: 'anonymous' | 'redirect' | 'rejected' | 'network-error'; path?: string }> {
  if (!options.token) {
    return { status: 'anonymous' };
  }

  try {
    const docs = await options.getDocuments();
    if (docs.length > 0) {
      const lastDoc = docs[0];
      return {
        status: 'redirect',
        path: `/viewer?docId=${lastDoc._id}&file=${encodeURIComponent(lastDoc.filename)}`,
      };
    }
    return { status: 'redirect', path: '/upload' };
  } catch (error) {
    if (isRejectedSessionError(error)) {
      options.clearSession();
      return { status: 'rejected' };
    }
    return { status: 'network-error' };
  }
}


export function clearRejectedBrowserSession(token: string | null | undefined): void {
  if (typeof window === 'undefined' || !token || window.localStorage.getItem('token') !== token) return;

  window.localStorage.removeItem('token');
  window.localStorage.removeItem('user');
  if (window.location.pathname !== '/') window.location.replace('/');
}
