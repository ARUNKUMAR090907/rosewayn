export class AppError extends Error {
  constructor(
    public code: string,
    message: string,
    public status = 400,
    public details?: unknown,
  ) {
    super(message);
    this.name = "AppError";
  }
}
export const badRequest = (msg: string, details?: unknown, code = "bad_request") => new AppError(code, msg, 400, details);
export const unauthorized = (msg = "Please sign in.") => new AppError("unauthorized", msg, 401);
export const forbidden = (msg = "You do not have permission to do that.") => new AppError("forbidden", msg, 403);
export const notFound = (msg = "Not found.") => new AppError("not_found", msg, 404);
export const conflict = (msg: string, code = "conflict", details?: unknown) => new AppError(code, msg, 409, details);
export const unprocessable = (msg: string, code = "unprocessable", details?: unknown) => new AppError(code, msg, 422, details);
export const rateLimited = (msg = "Too many requests. Please slow down and try again shortly.") => new AppError("rate_limited", msg, 429);
