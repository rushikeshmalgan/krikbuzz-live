// Logs the error's type and code only (a SQLSTATE such as 28P01, or ECONNREFUSED). The
// message is left out on purpose: a database or network error can name the database host
// or user, which come from DATABASE_URL.
export function errorLabel(error: unknown): string {
  if (!(error instanceof Error)) {
    return 'unknown error';
  }
  const code = 'code' in error && typeof error.code === 'string' ? ` ${error.code}` : '';
  return `${error.name}${code}`;
}
