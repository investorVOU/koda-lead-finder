import { writeFile, mkdir } from "node:fs/promises";
import { proposalContent, proposalPdf } from "../src/proposals.js";
import { fixtureProfile } from "../tests/helpers.js";
await mkdir(".tmp/pdfs", { recursive: true });
for (const country of ["Nigeria", "United Kingdom"]) {
  const lead = {
    name: "FIXTURE ONLY - Regional proposal check",
    country,
    city: "Fixture City",
    industry: "Professional services",
    location_verified: true,
    location_source_url: "https://fixture.example/location",
    project_requirements: {
      serviceId: "business-website",
      scope:
        "A five-page business website with service pages, a project gallery and an inquiry form.",
      confirmed: true,
    },
    opportunity: { service: "Website development" },
    audits: [
      {
        findings: [
          {
            id: "viewport",
            summary: "No viewport declaration on the sampled page",
            evidence: "HTML inspection found no viewport meta declaration.",
            verified: true,
            url: "https://fixture.example",
            service: "Website modernization",
          },
        ],
      },
    ],
  };
  await writeFile(
    `.tmp/pdfs/proposal-${country === "Nigeria" ? "ngn" : "usd"}.pdf`,
    proposalPdf(proposalContent(lead, fixtureProfile)),
  );
}
console.log("Created two labeled PDF fixtures for currency/layout verification.");
