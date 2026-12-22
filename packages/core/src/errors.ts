/** Errors the API turns into RFC 9457 problem details (SRS 8.5). */
export class UbyssError extends Error {
  readonly status: number;
  readonly title: string;
  readonly detail: string | undefined;
  readonly errors: string[] | undefined;

  constructor(status: number, title: string, detail?: string, errors?: string[]) {
    super(detail ? `${title}: ${detail}` : title);
    this.name = "UbyssError";
    this.status = status;
    this.title = title;
    this.detail = detail;
    this.errors = errors;
  }
}

export const notFound = (what: string) => new UbyssError(404, `${what} not found`);
export const invalid = (errors: string[], title = "The request is not valid") => new UbyssError(422, title, errors.join(" "), errors);
export const conflict = (detail: string) => new UbyssError(409, "Conflict", detail);
export const budgetBlocked = (detail: string) => new UbyssError(402, "Budget reached", detail);

/** Who is acting. Every query is scoped to the actor's org (SRS 8.7). */
export interface Actor {
  orgId: string;
  userId: string;
  /** Set for a task's own calls: the workspace it runs in, so connections it may not use are refused. */
  workspaceId?: string;
}
