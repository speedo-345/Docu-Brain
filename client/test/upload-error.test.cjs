const assert = require('node:assert/strict');
const test = require('node:test');
const { getUploadErrorMessage } = require('../lib/uploadError.ts');

test('returns server-provided upload error message when available', () => {
  const err = new Error('Request failed with status code 400');
  err.response = { status: 400, data: { error: 'Upload a valid PDF file.' } };
  assert.equal(getUploadErrorMessage(err), 'Upload a valid PDF file.');
});

test('maps common HTTP statuses without JSON bodies to actionable messages', () => {
  assert.equal(
    getUploadErrorMessage({ response: { status: 413, data: 'Payload Too Large' } }),
    'File is too large. Maximum size is 10 MB.'
  );
  assert.equal(
    getUploadErrorMessage({ response: { status: 401 } }),
    'Session expired. Please sign in again.'
  );
  assert.equal(
    getUploadErrorMessage({ response: { status: 403 } }),
    'You do not have permission to upload this document.'
  );
  assert.equal(
    getUploadErrorMessage({ response: { status: 502 } }),
    'Server error while uploading. Please try again.'
  );
});

test('handles timeout, network, and unknown errors clearly', () => {
  assert.equal(
    getUploadErrorMessage({ code: 'ECONNABORTED', message: 'timeout of 300000ms exceeded' }),
    'Upload timed out. Please try again.'
  );
  assert.equal(
    getUploadErrorMessage({ code: 'ERR_NETWORK', message: 'Network Error' }),
    'Network error while uploading. Check your connection and try again.'
  );
  assert.equal(
    getUploadErrorMessage(new Error('unexpected')),
    'Upload failed. Please try again.'
  );
});
