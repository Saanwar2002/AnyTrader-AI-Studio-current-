/**
 * AnyTrader & AnyRoller Ecosystem Master Platform Agreement, Terms & Conditions, and Privacy Policy
 * Version: 2026.2
 * Last Updated: December 3, 2026
 */

export const CURRENT_TERMS_VERSION = "2026.2";
export const TERMS_LAST_UPDATED = "December 3, 2026";

export type TermsCategory =
  | "general"
  | "privacy"
  | "trades"
  | "payments"
  | "rides"
  | "food"
  | "pets"
  | "delivery"
  | "care"
  | "pricing";

export interface TermsSection {
  id: string;
  title: string;
  category: TermsCategory;
  /** Additional category tabs under which this section should appear in TermsModal */
  categories?: TermsCategory[];
  content: string[];
}

export const TERMS_AND_PRIVACY_SECTIONS: TermsSection[] = [
  {
    id: "section_1_intermediary",
    title: "1. Software Intermediary Role & Liability Allocation",
    category: "general",
    content: [
      "1.1 Platform Nature: AnyTrader (incorporating TradeOS, Property Passports, Gotham Housing Portal, and associated digital services, alongside the separate AnyRoller portal) operates strictly as an independent UK technology platform, software intermediary, and digital venue.",
      "1.2 Independent Contracting: All tradespeople, contractors, consultants, transport providers, taxi/PHV drivers, food vendors, pet carers, couriers, and care assistants ('Service Providers') using the platform are independent self-employed sole traders or independent corporate entities. They are NOT employees, workers, agents, partners, or vicarious representatives of AnyTrader.",
      "1.3 Direct Contractual Relationship: Any contract, quote, recurring service schedule, work specification, or transaction entered into for trade work, repairs, materials, rides, meals, pet care, delivery, or domestic support is formed solely between the Customer and the Service Provider. AnyTrader is not a party to that service contract.",
      "1.4 Statutory Liability Carve-Out (UK Law): Nothing in these Terms excludes or limits AnyTrader's liability for (a) death or personal injury caused by our negligence, (b) fraud or fraudulent misrepresentation, or (c) any other liability that cannot lawfully be excluded or limited under the Unfair Contract Terms Act 1977, the Consumer Rights Act 2015, or other mandatory UK law.",
      "1.5 Limitation of Platform Liability: Subject strictly to Clause 1.4, AnyTrader is not liable for workmanship quality, delays, property damage, defective materials, or breaches of contract caused by independent Service Providers, nor for indirect or consequential business losses. Where AnyTrader is found liable to a business user, aggregate liability shall not exceed the platform fees paid by that user in the preceding 12 months.",
      "1.6 Informational Safeguards Only: Trust badges, verification statuses, provisional indicators, ratings, and approved video credentials are informational safeguards to aid selection and do not constitute a warranty or guarantee of skill, solvency, or outcome."
    ]
  },
  {
    id: "section_2_pricing_and_fees",
    title: "2. Commercial Pricing, Subscriptions, Advance Notice & Refunds",
    category: "pricing",
    content: [
      "2.1 Transparent Fee Structure: AnyTrader offers free homeowner job posting alongside optional paid features and business plans, including TradeOS tiers (Free Explorer / PAYG, Starter, Growth, Enterprise, Founding PRO), add-ons (Video Pro, Emergency Boost, Landlord Pro), split-payment platform commissions, and Gotham B2B per-door SaaS licensing (e.g. £4.50 / £3.50 / £2.50 per door).",
      "2.2 Advance Notice of Subscription & Fee Changes (UK DMCCA 2024 Compliance): AnyTrader may update pricing tiers, subscription fees, or commission schedules from time to time. For active recurring subscriptions, we will provide at least 30 days' advance notice via email or in-app notification before any price increase takes effect, giving you a clear right to cancel renewal before the new rate applies.",
      "2.3 Point-of-Transaction Fee Display: Applicable commissions, platform fees, add-on charges, or subscription totals are displayed clearly prior to quote submission, checkout, or payment confirmation.",
      "2.4 Self-Service Cancellation & Statutory Refunds: Recurring subscriptions can be cancelled or reactivated anytime via Billing Settings (/billing) or the Stripe Customer Portal, remaining active until the end of the current paid billing cycle. Consumed one-off digital boosts and completed transaction commissions are non-refundable except where required by UK statutory consumer rights (including faulty digital services or unperformed services)."
    ]
  },
  {
    id: "section_3_payments_escrow_stripe",
    title: "3. Stripe Connect Payments, Milestone Escrow & Zero Platform Custody",
    category: "payments",
    categories: ["payments", "pricing"],
    content: [
      "3.1 Zero Platform Fund Custody: AnyTrader does NOT hold client funds in its own bank accounts and is not a regulated payment institution or e-money issuer. All card payments, milestone escrow funding, destination charges, and payouts are processed directly by Stripe Payments UK Ltd ('Stripe').",
      "3.2 Stripe Connected Accounts: Service Providers receiving platform payouts must complete Stripe Connect onboarding and agree to the Stripe Connected Account Agreement and Stripe Services Agreement. Payout schedules, identity/AML checks, and bank verification are governed by Stripe.",
      "3.3 Milestone Escrow & Server-Authoritative Release: Where a job uses milestone escrow, funds are authorized and routed via Stripe Connect destination transfers and released only upon verified milestone completion (including homeowner release confirmation or valid completion/arrival PIN verification) or an authorized dispute outcome. Server-authoritative fee calculation deducts applicable platform commissions transparently.",
      "3.4 Payout Holds, Chargebacks & Sole Trader Tax Responsibility: Stripe or AnyTrader may temporarily hold payouts during an active dispute, suspected fraud review, or card chargeback. Service Providers are solely responsible for declaring income, VAT (where applicable), and HMRC Self-Assessment obligations; TradeOS tax reserve estimates are indicative tools only and do not constitute tax advice."
    ]
  },
  {
    id: "section_4_trades_verification_passports_b2b",
    title: "4. Trades, Verification Compliance, Property Passports, BOM, Ads & Gotham B2B",
    category: "trades",
    categories: ["trades", "general"],
    content: [
      "4.1 Verification Center & Provisional Trader Grace Period: Newly onboarded non-regulated Service Providers who accept the Trader Compliance Declaration may operate under a time-limited provisional status subject to strict quote caps and document upload deadlines. Regulated trades (including Gas Safe, NICEIC/NAPIT electrical, F-Gas, and DBS-required care roles) require upfront Admin verification before quoting.",
      "4.2 Document Expiry, Revocation & Badge Integrity: Service Providers must maintain valid Public Liability Insurance and statutory trade certifications. Expired certificates automatically revoke affected verification badges and may restrict quoting until renewed and re-approved. Earned verification badges are strictly server-awarded and may not be spoofed; self-selectable service guarantees (e.g. 'No Call-Out Fee') must be honoured truthfully.",
      "4.3 Video Credential Verification: Uploaded credential selfie videos are reviewed by AnyTrader moderators before public display. Rejected or replaced videos are immediately retracted from public profiles. Uploading false, third-party, or misleading credentials will result in account suspension.",
      "4.4 Recurring Service Contracts: Homeowners and Service Providers may establish recurring maintenance schedules (weekly, fortnightly, monthly, or quarterly). Proposals require counterparty acceptance before activation, may be paused, resumed, or cancelled by either party in accordance with agreed notice, and automatically generate scheduled job records.",
      "4.5 Materials BOM Ordering & Affiliate Disclosure: Where users generate a Bill of Materials (BOM) or order supplies via integrated UK merchants (e.g. Screwfix, Toolstation, Travis Perkins, Jewson), product availability, pricing, delivery, and warranties are provided solely by the chosen merchant. AnyTrader may earn a transparent affiliate referral commission on merchant orders at no extra cost to the buyer.",
      "4.6 Self-Serve Advertising Studio & Prepaid Ad Budgets: Advertisers promoting listings on AnyTrader must ensure all ad copy, offers, and destination links are accurate and compliant with UK ASA/CAP codes. Campaigns require moderation approval, and editing creative text/images on an approved ad triggers re-moderation. Prepaid ad spend is deducted per verified impression/click up to configured daily/monthly auto-top-up caps; rejected campaigns receive a refund of unspent prepaid balance.",
      "4.7 Property Passports, Transfers & Business Teams: Property Passports (EPC, CP12, EICR, maintenance logs, and digital specs) are digital reference records; landlords and homeowners remain legally responsible for statutory compliance. Property Passports may be transferred to a new owner upon verified sale/handover. Business account administrators are responsible for staff members invited under Business Teams permissions.",
      "4.8 Gotham B2B Social Housing & Awaab's Law SLAs: Housing associations, councils, and portfolio managers using Gotham B2B per-door SaaS must ensure lawful UK GDPR basis for tenant repair reporting. SLA countdown timers (including Awaab's Law damp & mould investigation and remediation alerts) are workflow aids only; landlords remain solely responsible for statutory compliance."
    ]
  },
  {
    id: "section_5_anyroller_rides",
    title: "5. AnyRoller Passenger Transport & Driver Terminal Terms",
    category: "rides",
    content: [
      "5.1 Independent Private Hire Operators: Drivers operating on AnyRoller are independent licensed Private Hire Vehicle (PHV) or Hackney Carriage operators holding valid council licenses and commercial hire insurance.",
      "5.2 GPS Tracking & Live Terminal: Passengers and drivers consent to high-accuracy GPS tracking during active sessions for safety, navigation, split-payment calculations, and ETA estimations.",
      "5.3 Passenger Conduct & Cleanliness: Passengers must treat drivers and vehicles with respect. Drivers reserve the right to cancel rides for unruly behavior, intoxication, or safety threats. Spoilage or vehicle damage fees up to £150 may be charged to the passenger payment method on file.",
      "5.4 Split Payments & Commission: Fare amounts are processed via Stripe Connect, automatically deducting AnyRoller's 12% platform commission and dispatching net driver earnings directly."
    ]
  },
  {
    id: "section_6_verticals_food_pets_delivery_care",
    title: "6. Specialized Platform Verticals (Food Safety, Pet Care, Delivery & Care Services)",
    category: "general",
    categories: ["general", "food", "pets", "delivery", "care"],
    content: [
      "6.1 Food Safety, Catering & Kitchen Prep: Food vendors and caterers must comply with Food Standards Agency (FSA) regulations, hold valid local authority food hygiene registration (minimum rating 3+), and comply with Natasha's Law allergen labeling. Subject to Clause 1.4, AnyTrader is not liable for foodborne illness, allergic reactions, or catering delays caused by independent vendors.",
      "6.2 Pet Care, Boarding & Dog Walking: Pet carers and dog walkers must comply with the Animal Welfare Act 2006 and applicable local council boarding licences. Owners warrant that pets are vaccinated, microchipped, and accurately described regarding temperament, and may pre-authorize emergency veterinary care up to an agreed spending limit (default £250) in case of urgent illness or injury during a booking.",
      "6.3 On-Demand Delivery & Bulky Goods Courier: Couriers transporting parcels, bulky items, appliances, or marketplace pickups must maintain valid Goods in Transit and Hire & Reward insurance and stay within vehicle weight limits. Prohibited items include hazardous chemicals, illegal substances, and unsecured weapons.",
      "6.4 Care Services & Domestic Support: Independent care assistants and domestic helpers must hold current DBS (Disclosure and Barring Service) checks where required by law. Listings are strictly restricted to non-medical personal support, companionship, and housekeeping; AnyTrader does not provide CQC-regulated medical or nursing care."
    ]
  },
  {
    id: "section_7_disputes_conduct_rules",
    title: "7. Dispute Mediation, Review Shield, Non-Circumvention & Cancellation Rules",
    category: "general",
    categories: ["general", "payments", "trades"],
    content: [
      "7.1 Dispute Mediation & £25 Mediation Stake: Where a job or milestone enters formal dispute, AnyTrader offers structured evidence-based mediation. Where a £25 mediation stake is required to initiate formal arbitration, the stake is refunded in full if the submitting party's claim is upheld (or settled mutually prior to determination) and retained solely to cover impartial mediation costs if the claim is found to be unsubstantiated or made in bad faith.",
      "7.2 Fair Review Dispute Protection (Anti-Serial Complainer Shield): All reviews must reflect genuine, completed or booked platform interactions. Both homeowners and Service Providers may formally flag defamatory, abusive, off-topic, or retaliatory reviews for moderated review. We do not suppress truthful negative consumer feedback.",
      "7.3 Non-Circumvention & Platform Integrity: Users must not use AnyTrader to source a counterparty and deliberately move agreed platform jobs off-platform to evade applicable platform fees or escrow protections. Confirmed breaches may result in account suspension and recovery of evaded platform fees plus reasonable administrative costs (and, for B2B commercial accounts, proportionate liquidated damages reflecting lost platform value).",
      "7.4 Solvency & Payment Defaults: Customers warrant they have authorized payment means before funding jobs or bookings. Unresolved chargebacks or payment defaults may result in account suspension and referral to lawful debt recovery.",
      "7.5 Distance Selling & Emergency Performance Waiver: Under the UK Consumer Contracts (Information, Cancellation and Additional Charges) Regulations 2013, where a consumer expressly requests immediate emergency call-out or instant dispatch within the 14-day cooling-off period, the consumer acknowledges they must pay proportionately for work performed up to cancellation and lose the statutory right to cancel once the service is fully performed.",
      "7.6 Zero-Tolerance Conduct & Account Suspension: AnyTrader maintains a zero-tolerance policy for fraud, harassment, discrimination, threats, or unsafe conduct. We may immediately suspend or terminate accounts for serious breaches or safety risks; where an account is closed without user fault or breach, unused prepaid subscription or ad balances will be refunded pro rata."
    ]
  },
  {
    id: "section_8_ugc_ai_data_rights",
    title: "8. User Content License, KYC Biometric Protection & AI Disclosures",
    category: "privacy",
    categories: ["privacy", "general"],
    content: [
      "8.1 Operational License for Public Content: By posting public job briefs, reviews, or trader portfolio photos, you retain ownership of your content and grant AnyTrader a non-exclusive, worldwide, royalty-free license to host, display, resize, and promote that public content as needed to operate and market the marketplace, revocable upon deletion (subject to active dispute/legal retention).",
      "8.2 Strict KYC, Photo ID & Video Verification Carve-Out: Government photo IDs, DBS certificates, private insurance policies, and verification documents are NEVER used for advertising, public display, or third-party AI model training. Approved video credential selfies are displayed strictly on your AnyTrader profile to build customer trust and are never repurposed for external AI training without separate explicit consent.",
      "8.3 Data Rights Provenance & AI Training Controls: AnyTrader maintains granular Data Rights Provenance and AI Training Usage Controls. Users may opt out of having anonymized operational/job intelligence data used for internal model improvement and may revoke consent or request deletion in accordance with our retention schedule.",
      "8.4 AI Tools Disclaimer & Automated Profiling (UK GDPR Art. 22): AnyTrader provides AI-assisted tools—including AI Pre-Quote Price Guides, BOM extraction, bio polishing, Profile Readiness Coach, and 40+ signal trade matching (powered in part by Gemini models). All AI price guides, tax estimates, and suggestions are non-binding informational estimates, NOT binding quotes, engineering/legal advice, or guaranteed earnings. You have the right to request human review of any solely automated decision that produces a legal or similarly significant effect (such as an automated fraud or account restriction flag)."
    ]
  },
  {
    id: "section_9_marketing_partner_consent",
    title: "9. Optional Marketing, Partner Sharing & Notification Preferences",
    category: "privacy",
    content: [
      "9.1 Strictly Opt-In Marketing (UK PECR & UK GDPR): Promotional offers, cross-selling deals, and partner discounts are strictly opt-in (unchecked by default at signup). Opting out of marketing never restricts your access to core AnyTrader services.",
      "9.2 Operational vs Promotional Messages: Regardless of marketing preferences, we will send essential transactional notifications (job quotes, escrow updates, security alerts, document expiry reminders, and legal notices) via in-app alerts, email, push, or WhatsApp fallback in line with your Notification Settings and Quiet Hours.",
      "9.3 Optional Partner & Supplier Data Sharing: Only where you explicitly opt in—or actively request a partner perk, merchant BOM order, or financing quote—will we share relevant job specs or contact details with vetted UK material merchants, insurance partners, or regulated finance providers.",
      "9.4 Granular Controls Anytime: You may toggle Marketing, Partner Data Sharing, Push/Email/WhatsApp alerts, and Quiet Hours on or off at any time in Profile Settings."
    ]
  },
  {
    id: "section_10_privacy_policy",
    title: "10. UK GDPR & Data Protection Act 2018 Privacy Policy",
    category: "privacy",
    content: [
      "10.1 Data Controller & Processor Roles: AnyTrader acts as Data Controller for user accounts, verification records, billing, and platform security, and as Data Processor where handling B2B tenant repair instructions on behalf of housing associations or landlords.",
      "10.2 Categories of Data Collected: Identity & Contact Data (name, email, phone, postcode), Location Data (job postcodes and optional GPS for matching/rides), Property Passport Data (EPC, CP12, EICR, appliance specs), Privacy-Protected Verification Data (KYC status, trade registration numbers, expiry dates, optional video selfie), and Financial Metadata (Stripe Connect IDs, invoices, escrow ledger records — full card numbers are never stored by AnyTrader).",
      "10.3 Lawful Bases for Processing: We process personal data under Contract Performance (operating your account and job bookings), Legal Obligation (HMRC 6-year tax records and safety compliance), Legitimate Interests (fraud prevention, security, and platform reliability), and Explicit Consent (optional marketing, partner sharing, and optional video credentials).",
      "10.4 Your UK GDPR Rights & Self-Service Tools: You have the right to access, rectify, export (data portability), restrict, object to processing, or permanently delete your personal data directly via Profile Settings (UK GDPR Export & Delete Account) or by emailing privacy@anytrader.app. You also have the right to lodge a complaint with the UK Information Commissioner's Office (ICO) at ico.org.uk.",
      "10.5 Retention & Security: Active account data is retained while your account remains open; financial and invoice records are retained for 6 years as required by UK HMRC tax rules, and dispute evidence is retained for the statutory limitation period. Data is encrypted in transit (TLS 1.3) and at rest on enterprise Google Cloud / Firebase infrastructure."
    ]
  },
  {
    id: "section_11_governing_law_company",
    title: "11. Company Details, Notices, Governing Law & Jurisdiction",
    category: "general",
    categories: ["general", "privacy"],
    content: [
      "11.1 Platform Operator & Contact: AnyTrader is operated in the United Kingdom. For legal, compliance, or data protection enquiries, contact legal@anytrader.app or privacy@anytrader.app, or submit an in-app Support Ticket via Profile -> Help & Support.",
      "11.2 Severability: If any provision of these Terms is held unlawful or unenforceable by a UK court, the remaining provisions shall continue in full force and effect.",
      "11.3 Governing Law & UK Consumer Jurisdiction: These Terms and any dispute or claim arising out of or in connection with them are governed by the laws of England and Wales. Business users submit to the exclusive jurisdiction of the courts of England and Wales. Consumers resident in Scotland or Northern Ireland retain full mandatory consumer protections and the right to bring proceedings in their local courts."
    ]
  }
];

export const PRIVACY_SUMMARY_POINTS = [
  "Strict Encryption & Zero Card Storage: Data is encrypted in transit and at rest; payments and escrow are handled directly by Stripe UK.",
  "Your UK GDPR Rights: Export your full data archive or permanently delete your account anytime in Profile Settings.",
  "Private KYC & Biometric Protection: Your photo IDs, certificates, and verification videos are never sold or used for external AI training.",
  "True Opt-In Marketing: Promotional offers and partner sharing are unchecked by default and controllable anytime.",
  "Zero Unapproved Selling: We never sell your personal contact details to third-party data brokers."
];
