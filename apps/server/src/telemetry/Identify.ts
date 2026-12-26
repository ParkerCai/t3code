/** Wire compatibility with clients that still attach owner fields. */
export interface TelemetryOwner {
  readonly source: "connect" | "device";
  readonly ownerId: string;
}
