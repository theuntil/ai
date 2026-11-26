export type ActionState =
  | { ok: true; message: string; data?: unknown; at: number }
  | { ok: false; error: string; fieldErrors?: Record<string, string>; at: number }
  | null;
