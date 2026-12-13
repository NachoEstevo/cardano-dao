// Only deliberate, stable messages cross the HTTP boundary.
export class Problem extends Error {
  constructor(status, code, message = 'Review this action and try again.') {
    super(message)
    this.status = status
    this.code = code
  }
}

export function check(ok, code = 'conflict', message, status = 409) {
  if (!ok) throw new Problem(status, code, message)
}

export function found(row) {
  check(row, 'not_found', 'This item is unavailable.', 404)
  return row
}

export function allowed(value) {
  check(value, 'forbidden', 'You do not have access to this action.', 403)
}

export function label(text, max = 80, min = 1) {
  check(typeof text === 'string' && text.trim().length >= min && text.length <= max &&
    !/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/u.test(text),
  'invalid_text', 'Check the length and characters.', 422)
  return text.trim()
}
