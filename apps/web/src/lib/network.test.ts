import { describe, expect, it } from 'vitest';
import { ApiError } from './api-client';
import { workErrorMessage } from './network';

describe('workErrorMessage', () => {
  it('tells the operator a retry is safe when the connection dropped', () => {
    const err = new ApiError({ status: 0, code: 'NETWORK_ERROR', title: 'Network error' });
    expect(workErrorMessage(err)).toMatch(/Confirm again: it is safe/);
  });

  it('shows the server’s explanation for business errors', () => {
    const err = new ApiError({
      status: 422,
      code: 'WRONG_LOCATION',
      title: 'Wrong bin',
      detail: 'This is A-01-04, go to A-01-02',
    });
    expect(workErrorMessage(err)).toBe('This is A-01-04, go to A-01-02');
  });
});
