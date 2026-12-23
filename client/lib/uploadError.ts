export function getUploadErrorMessage(
  error: unknown,
  fallback = 'Upload failed. Please try again.'
): string {
  const err = error as {
    code?: string;
    message?: string;
    response?: {
      status?: number;
      data?: { error?: unknown } | string;
    };
  } | null | undefined;

  const data = err?.response?.data;
  if (data && typeof data === 'object' && typeof data.error === 'string' && data.error.trim()) {
    return data.error.trim();
  }

  const status = err?.response?.status;
  if (status === 413) return `File is too large. Maximum size is ${process.env.NEXT_PUBLIC_CLOUD_DEMO === 'true' ? 4 : 10} MB.`;
  if (status === 401) return 'Session expired. Please sign in again.';
  if (status === 403) return 'You do not have permission to upload this document.';
  if (status === 400) return 'Invalid upload request. Please upload a valid PDF file.';
  if (status !== undefined && status >= 500) {
    return 'Server error while uploading. Please try again.';
  }

  if (err?.code === 'ECONNABORTED' || (typeof err?.message === 'string' && /timeout/i.test(err.message))) {
    return 'Upload timed out. Please try again.';
  }
  if (!err?.response && (err?.code === 'ERR_NETWORK' || err?.message === 'Network Error')) {
    return 'Network error while uploading. Check your connection and try again.';
  }

  return fallback;
}
