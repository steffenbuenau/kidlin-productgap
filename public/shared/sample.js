// An invented sample report, shown at #/sample so either side can see what the
// output looks like before anything is uploaded. Both products are fictional.

export const SAMPLE_REPORT = `> **Invented example.** Two fictional B2B SaaS products. This is the format and depth a real room produces.

## 1. Executive summary

Product A and Product B overlap in supplier onboarding and risk monitoring, the core of both products. Product A is stronger in data integration and enterprise reporting; Product B is stronger in field work and mobile audits. The products are largely complementary: about half of the capabilities are equivalent or partial overlaps, and each side brings a distinct set of features the other lacks. A combination would remove one of two onboarding and risk engines and keep both specialist modules.

## 2. Feature map

| Capability area | Feature | Product A | Product B | Gap type | Evidence A / B |
| --- | --- | --- | --- | --- | --- |
| Supplier management | Self-service supplier onboarding | Yes | Yes | Equivalent | shown / shown |
| Supplier management | Supplier master data sync | Yes | Partial | Partial overlap | shown / documented |
| Risk | Risk scoring per supplier | Yes | Yes | Equivalent | shown / shown |
| Risk | Adverse media screening | Yes | No | Only A | documented / – |
| Risk | Custom risk models | Partial | Yes | Partial overlap | claimed / shown |
| Compliance | Questionnaires and campaigns | Yes | Yes | Equivalent | shown / shown |
| Compliance | Audit trail export | Partial | Yes | Partial overlap | documented / shown |
| Field work | Mobile on-site audits, offline | No | Yes | Only B | – / shown |
| Field work | Photo evidence with geotag | No | Yes | Only B | – / shown |
| Integration | ERP connectors (pre-built) | Yes | No | Only A | shown / – |
| Integration | Public REST API | Yes | Partial | Partial overlap | documented / claimed |
| Reporting | Executive dashboards | Yes | Partial | Partial overlap | shown / shown |
| Platform | Single sign-on, role model | Yes | Yes | Equivalent | documented / documented |

## 3. Distinctive strengths of Product A

- Pre-built ERP connectors and a documented public API: the stronger data backbone.
- Adverse media screening built into the risk score.
- Enterprise reporting with board-level dashboards.

## 4. Distinctive strengths of Product B

- Mobile field audits that work offline, with geotagged photo evidence.
- Flexible custom risk models, shown in the demo.
- Complete audit trail export, shown end to end.

## 5. Integration and overlap notes

- Onboarding, risk scoring and questionnaires exist twice. A combined product would keep one engine; migrating customers off the other is the main integration cost.
- Product B's field module would sit on top of Product A's data backbone with little overlap.
- Product A's custom risk models are only claimed, Product B's are shown. Verify before assuming A's engine is the one to keep.

## 6. Open questions for diligence

- Product B's public API is only claimed. Ask for documentation and rate limits.
- Product A's custom risk models were not shown in any recording. Request a live demo.
- Neither side showed multi-tenant data separation. Check in a technical session.
`;
