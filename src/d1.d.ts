interface D1Meta {
  changes: number;
  last_row_id?: number;
  duration?: number;
  rows_read?: number;
  rows_written?: number;
  [key: string]: unknown;
}
interface D1Result<T = Record<string, unknown>> {
  success: boolean;
  results?: T[];
  meta: D1Meta;
  error?: string;
}
interface D1PreparedStatement {
  bind(...values: unknown[]): D1PreparedStatement;
  first<T = Record<string, unknown>>(colName?: string): Promise<T | null>;
  all<T = Record<string, unknown>>(): Promise<D1Result<T>>;
  run<T = Record<string, unknown>>(): Promise<D1Result<T>>;
}
interface D1Database {
  prepare(query: string): D1PreparedStatement;
  batch<T = unknown>(statements: D1PreparedStatement[]): Promise<D1Result<T>[]>;
}
