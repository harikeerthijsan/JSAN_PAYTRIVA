// Called once when the Next.js server starts. Starts the in-app background jobs (reminders,
// email delivery, cleanup) on the Node.js runtime. Set BACKGROUND_JOBS=disabled to turn them off.
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  if (process.env.NEXT_PHASE === "phase-production-build") return;
  const { backgroundJobsEnabled, startBackgroundJobs } = await import("@/lib/background-jobs");
  if (backgroundJobsEnabled()) startBackgroundJobs();
}
