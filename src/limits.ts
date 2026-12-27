import type { Request, RequestHandler } from "express";
import { ipKeyGenerator, rateLimit } from "express-rate-limit";

export interface Limits {
  perVisitorPerMinute: number;
  perVisitorPerDay: number;
  totalPerDay: number;
  /** Header in which the hosting service puts the visitor's address. Without it, the address of the connection counts. */
  visitorHeader?: string;
}

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

function limiter(windowMs: number, limit: number, error: string, key: (req: Request) => string): RequestHandler {
  return rateLimit({ windowMs, limit, message: { error }, keyGenerator: key, standardHeaders: "draft-8", legacyHeaders: false });
}

/**
 * Keeps one visitor, or all of them together, from using up the credit.
 * The counts are kept in memory, so they start over when the server restarts.
 */
export function questionLimits({ perVisitorPerMinute, perVisitorPerDay, totalPerDay, visitorHeader }: Limits): RequestHandler[] {
  const visitor = (req: Request) => ipKeyGenerator((visitorHeader && req.get(visitorHeader)) || req.ip || "unknown");
  return [
    limiter(MINUTE, perVisitorPerMinute, "Du spørger lidt for hurtigt. Vent et minut, og prøv igen.", visitor),
    limiter(DAY, perVisitorPerDay, "Du har brugt dine spørgsmål for i dag. Kom tilbage i morgen.", visitor),
    // Last, so that questions already turned away above don't use up everyone's share.
    limiter(DAY, totalPerDay, "Chatbotten har svaret på alt, hvad den kan i dag. Prøv igen i morgen.", () => "everyone"),
  ];
}
