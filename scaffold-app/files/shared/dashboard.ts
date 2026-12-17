import { z } from "zod";
export const periodSchema = z
  .object({
    preset: z.enum(["7d", "30d", "90d", "12m", "custom"]),
    start: z.iso.date().optional(),
    end: z.iso.date().optional(),
  })
  .refine(
    (p) =>
      p.preset !== "custom" || Boolean(p.start && p.end && p.start <= p.end),
    { message: "Choose a valid date range" },
  );
export const dashboardSchema = z.object({
  revenue: z.number(),
  sessions: z.number(),
  conversion: z.number(),
  labels: z.array(z.string()),
  revenueTrend: z.array(z.number()),
  sessionsTrend: z.array(z.number()),
  channels: z.array(z.object({ label: z.string(), value: z.number() })),
});
export type DashboardData = z.infer<typeof dashboardSchema>;
export function dashboardData(
  period: z.infer<typeof periodSchema>,
): DashboardData {
  const days =
    period.preset === "custom" && period.start && period.end
      ? Math.floor(
          (Date.parse(period.end) - Date.parse(period.start)) / 86400000,
        ) + 1
      : { "7d": 7, "30d": 30, "90d": 90, "12m": 365, custom: 30 }[
          period.preset
        ];
  const factor = days / 30;
  return {
    revenue: Math.round(48290 * factor),
    sessions: Math.round(24680 * factor),
    conversion: 0.038,
    labels: Array.from({ length: 12 }, (_, i) => `Week ${i + 1}`),
    revenueTrend: [
      2100, 2800, 2400, 3300, 3100, 3900, 3400, 4200, 3900, 4700, 4500, 5200,
    ].map((v) => Math.round(v * factor)),
    sessionsTrend: [
      1100, 1300, 1250, 1600, 1500, 1800, 1700, 2050, 1900, 2300, 2200, 2600,
    ].map((v) => Math.round(v * factor)),
    channels: [
      { label: "Organic search", value: Math.round(22120 * factor) },
      { label: "Direct", value: Math.round(13940 * factor) },
      { label: "Referral", value: Math.round(7860 * factor) },
      { label: "Social", value: Math.round(4370 * factor) },
    ],
  };
}
export const goalSchema = z.object({
  name: z.string().trim().min(2, "Give your goal a name"),
  target: z.number().positive("Enter a positive revenue target"),
});
export const goalResultSchema = z.object({ message: z.string() });
