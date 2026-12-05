import { z } from "zod";
export const discoveryStrategySchema = z
  .object({
    id: z.string().regex(/^[a-z0-9_-]{1,100}$/),
    name: z.string().min(1).max(100),
    enabled: z.boolean().default(false),
    countries: z.array(z.string().min(2).max(100)).min(1).max(50),
    cities: z.array(z.string().max(100)).max(100).default([]),
    industries: z.array(z.string().min(1).max(100)).min(1).max(100),
    preferredServices: z.array(z.string().max(100)).max(50).default([]),
    dailyDiscovery: z.number().int().min(0).max(1000).default(50),
    dailyOutreach: z.number().int().min(0).max(100).default(5),
    dailyApiBudget: z.number().min(0).max(1000).default(1),
    minScore: z.number().min(0).max(100).default(70),
    minProjectValue: z.number().min(0).max(1e12).default(0),
    currency: z.string().regex(/^[A-Z]{3}$/),
  })
  .strict();
export type DiscoveryStrategy = z.infer<typeof discoveryStrategySchema>;
export function defaultStrategies(): DiscoveryStrategy[] {
  return [
    discoveryStrategySchema.parse({
      id: "nigeria",
      name: "Nigeria",
      countries: ["Nigeria"],
      industries: [
        "real estate",
        "dental clinics",
        "automotive dealerships",
        "professional services",
      ],
      currency: "NGN",
    }),
    discoveryStrategySchema.parse({
      id: "international",
      name: "International",
      countries: [
        "United States",
        "United Kingdom",
        "Canada",
        "Australia",
        "United Arab Emirates",
        "Germany",
        "Netherlands",
      ],
      industries: [
        "real estate",
        "dental clinics",
        "automotive dealerships",
        "professional services",
      ],
      currency: "USD",
    }),
  ];
}
export function selectedStrategy(s: { strategies: DiscoveryStrategy[] }, index: number) {
  const all = s.strategies.filter((x) => x.enabled);
  return all.length ? all[index % all.length] : null;
}
export function leadStrategy(s: { strategies: DiscoveryStrategy[] }, lead: any) {
  return s.strategies.find((x) => x.enabled && x.id === lead.discovery_strategy_id) ?? null;
}
export function strategyQualified(
  strategy: DiscoveryStrategy | null,
  score: number,
  valuation: { min: number | null; currency: string | null; serviceId: string | null },
) {
  return (
    !strategy ||
    (score >= strategy.minScore &&
      (!strategy.preferredServices.length ||
        (!!valuation.serviceId && strategy.preferredServices.includes(valuation.serviceId))) &&
      (!strategy.minProjectValue ||
        (valuation.currency === strategy.currency &&
          valuation.min !== null &&
          valuation.min >= strategy.minProjectValue)))
  );
}
