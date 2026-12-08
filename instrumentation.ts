/* ============================================================
   Server startup checks.

   Next.js invokes `register()` once per server process. We validate
   the security environment here, but never crash the process: public
   catalogue pages must stay available while an operator fixes a
   missing Redis or proxy setting. Sensitive endpoints fail closed
   on their own when the limiter cannot operate.
   ============================================================ */

export async function register(): Promise<void> {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  // Do not run during `next build` static generation.
  if (process.env.NEXT_PHASE === "phase-production-build") return;

  const { validateSecurityConfig } = await import("@/lib/security/config");
  const { logSecurityEvent } = await import("@/lib/security/logging/security-logger");

  const problems = validateSecurityConfig();
  logSecurityEvent({
    event: "security_boot_check",
    level: problems.length > 0 ? "warn" : "info",
    metadata: {
      problems: problems.length,
      environment: process.env.NODE_ENV ?? "unknown",
    },
  });
}
