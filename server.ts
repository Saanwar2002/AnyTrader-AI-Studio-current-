import express from "express";
import { buildPartnerLeadDedupeKey } from "./src/lib/monetizationPerksHelpers.ts";
import { isTerminalSubscriptionStatus, resolveFreeTierAccountEligibility } from "./src/lib/billingSubscriptionHelpers.ts";
import { registerPropertyQuotaRoutes } from "./src/server/propertyQuotaRoutes.ts";
import { registerIntelligenceApiRoutes } from "./src/server/intelligence/intelligenceApiRoutes.ts";
import { botAutoTrainingEngine } from "./src/server/intelligence/botAutoTrainingEngine.ts";
import { partnerApiKeyService } from "./src/server/intelligence/partnerApiKeyService.ts";
import {
  isInternalAiUseAllowedForTenant,
  emitPartnerRevocationNoticeForTenant,
} from "./src/server/intelligence/piiRedactionAndExport.ts";
import { getSubscriptionIdForProduct, isExplicitMockSubscriptionAllowed, isMockSubscriptionId, resolveVerifiedSubscriptionTarget } from "./src/server/stripeSubscriptionGuards.ts";
import { buildLandlordCheckoutFulfillmentPatch, buildSubscriptionLifecyclePatch, extractInvoiceSubscriptionId, isStripeSubscriptionLifecycleEventType, resolveSubscriptionProductMatch } from "./src/server/subscriptionLifecycle.ts";
import { ownsStripeWebhookClaim } from "./src/server/stripeWebhookIdempotency.ts";
import { claimStripeEventLease, markStripeEventCompleted, markStripeEventFailed } from "./src/server/stripeWebhookHandler.ts";
import { generateFinancialReconciliationReport, executeReconciliationOperatorAction } from "./src/server/reconciliationReport.ts";
import { suspendOrDeleteAccount, reinstateSuspendedAccount, verifyTraderAccountWithProjection, reviewTraderVerificationDocument, saveTraderDocumentAiAnalysis } from "./src/server/accountLifecycle.ts";
import {
  FOUNDING_TRADER_COUNTER_DOC,
  applyFoundingTraderIdFromHandle,
  buildFoundingRevocationPatch,
  readCounterInTx,
} from "./src/server/unifiedIdEngine.ts";
import {
  lookupAdminEntities,
  getAdminEntityTree,
} from "./src/server/adminEntityTree.ts";
import {
  assertAiBudgetAvailable,
  recordAiSpendIncrement,
  invalidateAiBudgetCache,
  resetMonthlyAiSpendCommand,
} from "./src/server/aiBudgetGuard.ts";
import { resolveEffectiveMonetizationPolicy } from "./src/lib/monetizationMode.ts";
import { publishPlatformPricingConfigAtomic } from "./src/server/pricingConfigPublish.ts";
import { createMediationStakePaymentIntent, confirmMediationStakePayment, recordMediationStakePaymentFailure } from "./src/server/mediationStake.ts";
import { getRefundEventReconciliationStatus, recordConfirmedRefund, reconcilePaymentRefundAggregates } from "./src/server/refundReconciliation.ts";
import { listAllChargeRefunds } from "./src/server/stripeRefundPagination.ts";
import { evaluateCheckoutIntentBinding, transitionCheckoutIntentState, sweepStaleCheckoutIntents } from "./src/server/checkoutIntentIntegrity.ts";
import {
  assertPayoutEligibleRole,
  ensureStripeAccountForProvider,
  ensureStripeCustomerIdForUser,
  reconcileStripeAccountUpdatedWebhook,
} from "./src/server/stripeConnectHelpers.ts";
import {
  listCustomerPaymentMethods,
  setCustomerDefaultPaymentMethod,
  detachCustomerPaymentMethod,
  syncDefaultPaymentMethodFromSetupSession,
  PaymentMethodRouteError,
} from "./src/server/stripePaymentMethods.ts";
import { executeUpgradeHomeownerToTraderCommand } from "./src/server/accountUpgrade.ts";
import {
  executeExportUserDataCommand,
  executeSelfServiceAccountDeletionCommand,
} from "./src/server/accountGdpr.ts";
import {
  executeTransitionRideCommand,
  executeCompleteRideCommand,
  executeCancelRideCommand,
  fulfillTaxiTripCheckout,
  verifyAndSyncTripCheckoutPayment,
  createDriverFeeSettlementCheckout,
  fulfillDriverFeeSettlementWebhook,
  createPassengerPendingChargesCheckout,
  fulfillPassengerPendingChargesWebhook,
  refundTaxiRidePaymentCommand,
  recordDriverOnlineHeartbeat,
  submitDriverComplianceDocumentCommand,
  reviewDriverComplianceDocumentCommand,
} from "./src/server/rideLifecycleCommands.ts";
import { DEFAULT_RIDES_FARE_CONFIG, loadRidesFareConfig } from "./src/server/rideFareCalculator.ts";
import {
  dispatchRideOffersCommand,
  executeAddRideTipCommand,
  executeCreateRideBookingCommand,
  executeDeclineRideOfferCommand,
  executePassengerUpdateRideCommand,
  executeRateDriverCommand,
  executeRatePassengerCommand,
  executeReassignDelayedRideCommand,
  getSanitizedNearbyDrivers,
  notifyRideCounterpartyPush,
  runFairnessDispatchCycle,
  runFairnessDispatchForRide,
  RIDE_OFFER_CHANNEL_ID,
  RIDE_UPDATES_CHANNEL_ID,
} from "./src/server/rideOfferDispatch.ts";
import type { ViteDevServer } from "vite";
import fs from "fs";
import path from "path";
import crypto from "crypto";

import dotenv from "dotenv";
import admin from "firebase-admin";
import { getFirestore } from "firebase-admin/firestore";
import firebaseConfig from "./firebase-applet-config.json" with { type: "json" };
import { GoogleGenAI } from "@google/genai";
import jwt from "jsonwebtoken";
import cron from "node-cron";
import Stripe from 'stripe';
import twilio from 'twilio';
import rateLimit from "express-rate-limit";
import { startInstantMatchEngine, advanceInstantMatchAfterDecline } from "./instantMatchWorker.ts";
import * as geminiServer from "./src/services/geminiServer.ts";
import {
  getAiAgentSettingsServer,
  isAiAgentEnabledServer,
  updateAiAgentSettingsServer,
  executeServerAgentScan,
  executeServerAgentAction,
  executeSentinelMitigationServer,
  redeemTraderRetentionOfferServer,
  dismissTraderRetentionOfferServer,
  runAutoComplianceDispatchesIfEnabled,
  listMerchantPriceCatalogServer,
  upsertMerchantPriceCatalogServer,
  deleteMerchantPriceCatalogItemServer,
  lookupVerifiedMerchantPrices,
  getAgentRoiAndGuardrailSummaryServer,
} from "./src/server/aiAgentOperations.ts";
import { sendHttpError, BadRequestError, UnauthorizedError, ForbiddenError, NotFoundError, ConflictError, InternalServerError, ServiceUnavailableError, TooManyRequestsError } from "./src/server/httpErrors.ts";
import {
  runProductionChecks,
  runRuntimeReadinessCheck,
  evaluateStartupPreflightPolicy,
  createRuntimeReadinessGate,
} from "./src/server/productionChecks.ts";
import { isMaintenanceModeActive, invalidateMaintenanceCache, createMaintenanceEmergencyStopMiddleware } from "./src/server/maintenanceGate.ts";
import { createAppCheckMiddleware } from "./src/server/appCheckMiddleware.ts";
import { verifyFirebaseIdTokenWithRevocation } from "./src/server/tokenVerification.ts";
import {
  createAppointmentCommand,
  updateAppointmentStatusCommand,
  updateAppointmentServicesCommand,
} from "./src/server/appointmentsEngine.ts";
import { executeSubmitVerificationDocumentCommand } from "./src/server/verificationLifecycle.ts";
import { executeSubmitVideoVerificationCommand } from "./src/server/videoVerificationLifecycle.ts";
import {
  getSiteVisitEntitlementsCommand,
  startSiteVisitTrialCommand,
  activatePlatinumIncludedSoloCommand,
  updateSiteVisitCompanySettingsCommand,
} from "./src/server/siteVisitFoundation.ts";
import {
  normalizeSiteVisitCompanySettings,
  resolveSiteVisitPlanKeyFromPriceId,
  SITE_VISIT_PLAN_SPECS,
} from "./src/lib/siteVisitEntitlements.ts";
import {
  listSiteVisitCustomersCommand,
  createSiteVisitCustomerCommand,
  updateSiteVisitCustomerCommand,
  listPriceBookItemsCommand,
  createPriceBookItemCommand,
  updatePriceBookItemCommand,
  archivePriceBookItemCommand,
  listSiteVisitTeamMembersCommand,
  upsertSiteVisitTeamMemberCommand,
  removeSiteVisitTeamMemberCommand,
  listSiteVisitsCommand,
  createSiteVisitCommand,
  updateSiteVisitCommand,
  completeSiteVisitCommand,
  listSiteVisitInvoicesCommand,
  approveSiteVisitInvoiceCommand,
  rejectSiteVisitInvoiceCommand,
  voidSiteVisitInvoiceCommand,
  recordSiteVisitManualPaymentCommand,
} from "./src/server/siteVisitOperations.ts";
import {
  createSiteVisitPayLinkCommand,
  getPublicSiteVisitInvoiceCommand,
  createPublicSiteVisitCheckoutCommand,
  fulfillSiteVisitInvoicePaymentCommand,
  sendSiteVisitInvoiceCommand,
  syncSiteVisitToPropertyPassportCommand,
  runSiteVisitOverdueRemindersCron,
  recordSiteVisitOverageUsage,
  reconcileSiteVisitTierDiscount,
} from "./src/server/siteVisitSprint3.ts";
import {
  draftSiteVisitLinesWithAiCommand,
  getXeroIntegrationStatusCommand,
  createXeroAuthUrlCommand,
  handleXeroOAuthCallbackCommand,
  disconnectXeroIntegrationCommand,
  syncSiteVisitInvoiceToXeroCommand,
  exportSiteVisitAccountingCsvCommand,
  getSiteVisitAdminAnalyticsCommand,
} from "./src/server/siteVisitSprint4.ts";
import {
  startBookkeepingTrialCommand,
  createBookkeepingEntryCommand,
  updateBookkeepingEntryCommand,
  deleteBookkeepingEntryCommand,
  getBookkeepingLedgerCommand,
  getLiveTaxYearSummaryCommand,
  exportBookkeepingAccountantCsvCommand,
  scanBookkeepingReceiptWithAiCommand,
  recordPlatformBillingChargeForBookkeeping,
} from "./src/server/bookkeepingService.ts";

import {
  executeAdminSetUserSuspensionCommand,
  executeUpdateRideBlocklistCommand,
  executeAdminManualDispatchCommand,
  computeLiveDemandZonesAndSurge,
  executeCreateSosAlertCommand,
  executeUpdateSosAlertCommand,
  executeListAnyRollerUsersCommand,
  executeDeleteAnyRollerUserCommand,
} from "./src/server/anyrollerTerminalSync.ts";

const requireAppCheck = createAppCheckMiddleware();
import {
  sanitizePropertyTenantContext,
  resolveTenantIssueCreationPayload,
  TenantIssueValidationError,
} from "./src/server/propertyLifecycleHelpers.ts";
import { assertCanReadJobIntelligence } from "./src/server/intelligence/jobIntelligenceAccess.ts";
import {
  resolveAdminCapabilityTier,
  resolveAdminActorContext,
  assertAdminCapability,
  assertAdminScope,
  createDualControlApprovalRequest,
  reviewDualControlApprovalRequest,
  consumeDualControlApproval,
  enqueueAdminBroadcastCommand,
  upsertFeatureFlagCommand,
  listFeatureFlagsCommand,
  getOperationalHealthSnapshot,
  DUAL_CONTROL_THRESHOLD_GBP,
  type AdminCapabilityTier,
  type AdminActor,
  type AdminScopeRequirement,
} from "./src/server/adminGovernance.ts";
import {
  assertAdminEscrowReleaseAuthorized,
  resolveMilestoneTargetAmountGbp,
} from "./src/server/escrowAdminGuard.ts";
import { isClientProfileFallbackAllowed } from "./src/lib/signupValidation.ts";
import { buildCompactAdminClaims } from "./src/lib/adminRbacPolicy.ts";
import {
  executeAdminResolveDisputeCommand,
  executeAdminVideoVerificationCommand,
  executeAdminProvisionalOverrideCommand,
  executeAdminModerateReviewCommand,
} from "./src/server/adminControlCommands.ts";
import { FirestoreRateLimitStore } from "./src/server/distributedRateLimit.ts";
import {
  reportOrBlockChatParticipantCommand,
  unblockChatParticipantCommand,
  listUserChatBlocksCommand,
} from "./src/server/chatSafety.ts";
import {
  processSmsQueueCommand,
  runConsultancyRecurringSessionCreatorCommand,
  runConsultancyScoreRecalculatorCommand,
  publishMatureCoolingOffReviewsCommand,
  buildCronDispatchResponse,
  fetchPostcodeWithTimeout,
} from "./src/server/cronWorkers.ts";
import { validateJobTransition, validateMilestoneTransition, validateRideTransition, validateQuoteTransition, JobStatus } from "./src/server/stateMachine.ts";
import { PaymentLedgerEngine } from "./src/server/paymentLedger.ts";
import { sanitizeRedirectUrl, getAuthoritativeAppUrl } from "./src/server/paymentVerification.ts";
import { assertResourceOwner, assertCanManageMilestone, sanitizeClientPayload, validateNotificationPayload, authorizeNotificationRequest, isUserAdminClaim } from "./src/server/authorization.ts";
import {
  assertCanReview,
  evaluateSerialComplainerAdjustment,
  ReviewType,
  getJobParticipantIds,
} from "./src/server/reviewAuthorization.ts";
import { executeBootstrapProfileCommand, bootstrapProfileSchema } from "./src/server/accountBootstrap.ts";
import {
  executeAcceptTermsCommand,
  executeSyncExpiredVerificationDocsCommand,
  executeRemoveVideoVerificationCommand,
  executeListBusinessTeamCommand,
  executeSendBusinessTeamInviteCommand,
  executeRevokeBusinessTeamInviteCommand,
  executeAcceptBusinessTeamInviteCommand,
  executeRemoveBusinessTeamMemberCommand,
} from "./src/server/slice1AccountCommands.ts";
import {
  listAuthoritativeNotifications,
  markAuthoritativeNotificationRead,
  deleteAuthoritativeNotification,
  registerAuthoritativePushToken,
  unregisterAuthoritativePushToken,
  dispatchAuthoritativeFcmPush,
  sendAuthoritativeChatPush,
} from "./src/server/notificationEngine.ts";
import {
  getMetaWhatsAppConfig,
  verifyMetaWebhookSignature,
  enqueueWhatsAppFallback,
  processWhatsAppFallbackQueue,
  createWhatsAppActivationLink,
  getUserNotificationPreferences,
  updateUserNotificationPreferences,
  recordUserChatPresence,
  handleMetaWhatsAppWebhook,
  type WhatsAppContextType,
} from "./src/server/whatsappNotificationEngine.ts";
import {
  buildAndroidAssetLinksPayload,
  buildAppleAppSiteAssociationPayload,
} from "./src/server/mobileDeepLinks.ts";
import {
  generateAuthoritativeSsoToken,
  executeAuthoritativeAccountLinking,
} from "./src/server/ssoClaimIntegrity.ts";
import { AbuseDefenseEngine } from "./src/server/abuseDefense.ts";
import { BusinessLogicDefense } from "./src/server/businessLogicDefense.ts";
import { domainEvents } from "./src/server/domainEvents.ts";
import { resolveAuthoritativeLineItem, SERVER_PRICING_CATALOG, calculateGothamSaaSPlanServer, getDynamicFirestoreConfigs } from "./src/server/pricingCatalog.ts";
import { normalizeTraderTier } from "./src/lib/traderTierPricing.ts";
import { resolveTrustedCanonicalIdentity } from "./src/server/identity.ts";
import { executeCreateJobCommand, executeUpdateJobCommand, executeDeleteJobCommand, resolveCreateJobQuota } from "./src/server/createJobCommand.ts";
import {
  EMERGENCY_QUOTA_COLLECTION,
  getUtcMonthKey,
  getEmergencyQuotaDocId,
  resolveDirectEmergencyMonthlyLimit,
  resolveEmergencyRequiresPaidUpgrade,
  resolveFreeMonthlyEmergencyLimit,
  computeEmergencyAllowanceState,
} from "./src/lib/emergencyAllowance.ts";
import {
  DEFAULT_EMERGENCY_BOOST_DURATION_HOURS,
  DEFAULT_EMERGENCY_BOOST_EXTRA_RADIUS_MILES,
  DEFAULT_EMERGENCY_BOOST_MAX_RECIPIENTS,
  DEFAULT_EMERGENCY_BOOST_PRICE_GBP,
  DEFAULT_INSTANT_MATCH_PRICE_GBP,
  isEmergencyBoostEnabled,
  isInstantMatchEnabled,
  resolveEmergencyBoostDurationHours,
  resolveEmergencyBoostExtraRadiusMiles,
  resolveEmergencyBoostMaxRecipients,
  resolveEmergencyBoostPriceGbp,
  resolveInstantMatchPriceGbp,
} from "./src/lib/paidAddonPricing.ts";
import { executeQuoteCommand, executeAcceptQuoteCommand } from "./src/server/quoteCommands.ts";
import { executeAcceptRideCommand } from "./src/server/driverAuthorization.ts";
import { executeCreateTripPaymentCommand } from "./src/server/tripPaymentAuthorization.ts";
import { executeJobLifecycleCommand, executeJobScheduleActionCommand, executeRequestCompletionSignOffCommand } from "./src/server/jobLifecycleCommands.ts";
import {
  executeJoinLaunchWaitlistCommand,
  listAdminLaunchWaitlist,
  notifyLaunchWaitlistAreaCommand,
  executeCreatePostcodeChangeRequestCommand,
  executeReviewPostcodeChangeRequestCommand,
} from "./src/server/launchWaitlistAndPostcodeChange.ts";
import {
  resolveAnyRollerLaunchPostcodePolicy,
  sanitizeAllowedPostcodesList,
} from "./src/lib/launchPostcodePolicy.ts";
import {
  executeInviteTraderToJobCommand,
  executeDeclineJobInviteCommand,
  executeOpenDirectJobToPublicCommand,
  executeCreateBomOrderCommand,
  executeGenerateRecurringJobCommand,
} from "./src/server/stage1Commands.ts";
import {
  proposeRecurringScheduleCommand,
  updateRecurringScheduleStatusCommand,
} from "./src/server/recurringContractsEngine.ts";
import {
  updateBomOrderStatusCommand,
  syncBomOrderToPropertyPassportCommand,
} from "./src/server/bomOrderLifecycle.ts";
import {
  executeUpdateBomDraftCommand,
  executeTraderBomSpecCheckCommand,
  executeCreateShowroomPassCommand,
  executeRecordSelfPurchaseCommand,
  executeConfirmMaterialsOnSiteCommand,
} from "./src/server/bomCollaboration.ts";
import {
  getBomSettlementConfig,
  saveBomSettlementConfigCommand,
  createBomCheckoutSessionCommand,
  fulfillBomOrderPaymentCommand,
  publishJustInTimeCourierJob,
  runPreStartSiteReadinessCheckCron,
  executeSwitchToExpressCourierCommand,
  executeFlagBomLineIssueCommand,
  executeResolveBomLineDisputeCommand,
  executeConfirmBomInspectionCommand,
  runBomEscrowAutoReleaseCron,
  listAdminBomLineDisputesCommand,
} from "./src/server/bomSettlementEngine.ts";
import {
  upsertTradeMerchantCommand,
  listTradeMerchantsAdminCommand,
  setTradeMerchantStatusCommand,
  rankPartnerMerchantsForBom,
  verifyMerchantMagicLinkToken,
  getMagicLinkOrderContextCommand,
  executeMerchantFulfillmentActionCommand,
  executeRespondToSubstituteProposalCommand,
  createMerchantStripeConnectLinkCommand,
  listMerchantPortalOrdersCommand,
  listAdminMerchantPayoutsCommand,
  listAdminBomRfqsCommand,
} from "./src/server/merchantPartnerEngine.ts";
import {
  getActiveQuickFillPillsForClient,
  getQuickFillPillsConfig,
  refreshDailyQuickFillPillsCommand,
  saveQuickFillPillsAdminConfigCommand,
} from "./src/server/quickFillPillsEngine.ts";
import {
  executeBroadcastBomRfqCommand,
  listJobBomRfqsCommand,
  getRfqMagicLinkContextCommand,
  verifyRfqMagicLinkToken,
  executeSubmitBomRfqQuoteCommand,
  executeSelectBomRfqQuoteCommand,
  executeRefreshBomRfqPriceCommand,
  executeSetJobContingencyCapCommand,
  executeCreateUrgentVariationBomCommand,
  executeRespondUrgentVariationBomCommand,
  executeRecordBomLeftoverCommand,
} from "./src/server/bomPhase4Engine.ts";
import { 
  startPublicJobCardsSync, 
  backfillPublicJobCards, 
  sanitizeJobToPublicCard,
  startPublicPropertiesSync,
  backfillPublicProperties,
  sanitizePropertyToPublicPassport,
  isPropertyEligibleForPublicPassport,
  startPublicAdsSync,
  backfillPublicAds,
  isDirectJob
} from "./src/server/projectionSync.ts";
import {
  jobIntelligenceService,
  propertyIntelligenceService,
  qualityReviewService,
  controlledBackfillEngine,
  evidenceRegistry,
  intelligenceTaskQueue,
  immutableIntelligenceStore,
  buildIdempotencyKey,
  processAICandidateToCanonical,
  resolveAuthoritativeJobPropertyId,
  AICandidateSecurityError,
  validateAndSanitizeAICandidate,
  TrustedServerContext,
  INTELLIGENCE_PIPELINE_VERSION,
  INTELLIGENCE_SCHEMA_VERSION,
  PredictiveMaintenanceService,
  enqueuePredictiveMaintenanceTask,
  RecordPredictiveMaintenanceInput,
  PropertyPassportService,
  propertyPassportService,
  GeneratePropertyPassportInput,
  enqueuePropertyPassportTask,
  BuyerIntelligenceService,
  buyerIntelligenceService,
  GenerateBuyerIntelligenceInput,
  enqueueBuyerIntelligenceTask,
  ContractorArchiveRightsService,
  contractorArchiveRightsService,
  ContractorArchiveSecurityError,
  ContractorArchiveValidationError,
  DataClassificationEligibilityService,
  dataClassificationEligibilityService,
  DataClassificationSecurityError,
  DataClassificationValidationError,
  AiTrainingUsageControlsService,
  aiTrainingUsageControlsService,
  AiUsageControlsSecurityError,
  AiUsageControlsValidationError,
  computeJobAnalysisVersionHash,
  computeSha256,
  DataRetentionService,
  dataRetentionService,
  DataRetentionSecurityError,
  DataRetentionValidationError,
  DataRetentionNotFoundError,
} from "./src/server/intelligence/index.ts";
import { enqueueOutreachMessageCommand, listOutreachQueueCommand } from "./src/server/outreachQueue.ts";
import { updateFieldEntityWithOwnershipGuard } from "./src/server/fieldOperationsCommands.ts";
import { executeDriverPayoutOrchestrationCommand } from "./src/server/driverPayoutOrchestration.ts";
import {
  runBootstrapSequence,
  verifyFirestoreReadiness,
  verifyIntelligenceHandlersRegistered,
  BootstrapLifecycleHooks
} from "./src/server/bootstrap.ts";
import {
  acquireSchedulerLock,
  renewSchedulerLeaseHeartbeat,
  releaseSchedulerLock,
} from "./src/server/schedulerLock.ts";
import { dispatchTransactionalEmail } from "./src/server/emailTransport.ts";
import {
  createAndDispatchStaffInvitation,
  acceptStaffInvitationToken,
  updateStaffAdminAccessCommand,
  revokeStaffAdminAccessCommand,
  StaffInvitationError,
} from "./src/server/staffInvitations.ts";
import {
  parseAdminBackfillOptions,
  BackfillValidationError,
} from "./src/server/intelligence/backfillEngine.ts";
import { isStripeChargebackEventType, processStripeChargebackEvent } from "./src/server/chargebackLifecycle.ts";
import {
  filterEligibleLeadRecipients,
  distributeJobLeadsAuthoritative,
  expandLowQuoteJobsWave2,
  dispatchDeferredExclusiveWindowPushes,
  notifyFifteenMinEmergencyUpgradeOffers,
  countEligibleEmergencyLocalPros,
} from "./src/server/leadDistribution.ts";
import {
  createManualInvoiceCommand,
  createOrGetJobInvoiceCommand,
  updateManualInvoiceStatusCommand,
  deleteManualInvoiceCommand,
  getSanitizedSharedInvoiceCommand,
} from "./src/server/invoiceCreation.ts";
import {
  resolveInstantMatchPaymentIntentId,
  canReplaceLinkedSubscription,
  resolveSubscriptionPeriodEndIso,
} from "./src/server/slice2MoneyFlowHelpers.ts";
import {
  resolveInstantMatchDispatchLimits,
  respondToInstantMatchAttempt,
  updateInstantMatchSettingsCommand,
} from "./src/server/instantMatchEligibility.ts";
import { hasExclusiveLeadAccess } from "./src/lib/unifiedJobMatching.ts";
import {
  createBannerAdCommand,
  createCpcCampaignCommand,
  deleteAdCommand,
  editAdCreativeCommand,
  moderateAdCommand,
  processAdAutoTopUpCommand,
  toggleAdActiveCommand,
  topUpAdCampaignCommand,
  trackSponsoredAdEventCommand,
  updateAdAutoTopUpSettingsCommand,
} from "./src/server/adEngine.ts";
import {
  createFlashDealCommand,
  updateFlashDealCommand,
  deleteFlashDealCommand,
} from "./src/server/flashDealsEngine.ts";
import {
  executeProviderPayoutCommand,
  reconcileStaleProviderPayoutsCommand,
} from "./src/server/providerPayoutCommand.ts";

dotenv.config();



// Real-time Firestore sync for Gemini Category Prompt Layer
const startCategoryRegistrySyncWorker = (firestoreDb: admin.firestore.Firestore) => {
  try {
    let unsubCat: (() => void) | null = null;
    let unsubSyn: (() => void) | null = null;

    unsubCat = firestoreDb.collection("platform_categories").onSnapshot((snapshot) => {
      const categories: any[] = [];
      snapshot.forEach((doc) => {
        categories.push({ id: doc.id, ...doc.data() });
      });
      if (categories.length > 0) {
        geminiServer.syncCategoryRegistryServer(categories);
        console.log(`[Gemini Sync] Synchronized ${categories.length} Firestore categories to AI prompt layer.`);
      }
    }, (err: any) => {
      const msg = err?.message || String(err);
      if (err?.code === 7 || msg.includes("7") || msg.includes("PERMISSION_DENIED") || msg.includes("Missing or insufficient permissions") || msg.includes("UNAUTHENTICATED") || msg.includes("Could not load the default credentials")) {
        if (unsubCat) {
          try { unsubCat(); } catch {}
        }
        return;
      }
      console.warn("[Gemini Sync] Firestore category sync listener notice:", msg);
    });

    unsubSyn = firestoreDb.collection("dynamic_search_synonyms").onSnapshot((snapshot) => {
      const synonyms: any[] = [];
      snapshot.forEach((doc) => {
        synonyms.push({ id: doc.id, ...doc.data() });
      });
      if (synonyms.length > 0) {
        geminiServer.syncCategoryRegistryServer(undefined, synonyms);
        console.log(`[Gemini Sync] Synchronized ${synonyms.length} search synonyms to AI prompt layer.`);
      }
    }, (err: any) => {
      const msg = err?.message || String(err);
      if (err?.code === 7 || msg.includes("7") || msg.includes("PERMISSION_DENIED") || msg.includes("Missing or insufficient permissions") || msg.includes("UNAUTHENTICATED") || msg.includes("Could not load the default credentials")) {
        if (unsubSyn) {
          try { unsubSyn(); } catch {}
        }
        return;
      }
      console.warn("[Gemini Sync] Firestore synonym sync listener notice:", msg);
    });
  } catch (syncErr: any) {
    // Gracefully handle if DB is unavailable
  }
};

// Initialize Firebase Admin
let db: admin.firestore.Firestore | null = null;
let isApplicationReady = false;
let bootstrapError: string | null = null;

export async function initializeFirebaseAdminAsync(): Promise<{ app: admin.app.App; db: admin.firestore.Firestore }> {
  let app: admin.app.App;
  if (admin.apps.length > 0 && admin.apps[0]) {
    app = admin.apps[0]!;
  } else {
    app = admin.initializeApp({
      projectId: firebaseConfig.projectId,
      storageBucket: process.env.FIREBASE_STORAGE_BUCKET || firebaseConfig.storageBucket,
    });
    console.log("Firebase Admin initialized for project:", firebaseConfig.projectId);
  }

  const dbId = firebaseConfig.firestoreDatabaseId || "(default)";
  let firestoreDb: admin.firestore.Firestore;

  try {
    firestoreDb = getFirestore(app, dbId);
  } catch (err: any) {
    if (dbId !== "(default)") {
      console.warn(`Falling back to (default) database due to issue with: ${dbId}`);
      firestoreDb = getFirestore(app, "(default)");
    } else {
      throw err;
    }
  }

  // Defense-in-depth: Canonical intelligence records carry explicit undefined for optional fields.
  // Enabling ignoreUndefinedProperties ensures writes containing undefined properties do not throw in production.
  try {
    firestoreDb.settings({ ignoreUndefinedProperties: true });
  } catch {
    // settings() throws if the instance has already been initialized or used — safe to ignore.
  }

  db = firestoreDb;
  return { app, db: firestoreDb };
}

export function registerIntelligenceTaskHandlers(overrideDb?: any): void {
  if (
    !overrideDb &&
    intelligenceTaskQueue.hasHandler("job_extraction") &&
    intelligenceTaskQueue.hasHandler("property_rollup") &&
    intelligenceTaskQueue.hasHandler("predictive_maintenance") &&
    intelligenceTaskQueue.hasHandler("property_passport") &&
    intelligenceTaskQueue.hasHandler("buyer_intelligence")
  ) {
    return;
  }

  intelligenceTaskQueue.registerHandler("job_extraction", async (task) => {
    const payload = (task.payload || {}) as any;
    const job = payload.job;
    if (!job) throw new Error("Missing job payload for extraction");

    const activeDb = overrideDb || payload.db || payload.firestoreDb || (intelligenceTaskQueue as any).firestoreDb || db;
    if (!activeDb) {
      throw new AICandidateSecurityError("Firestore DB reference is required to validate evidence lineage and persist intelligence");
    }

    // Resolve authoritative propertyId from transactional jobs collection
    let authoritativePropertyId = job.propertyId;
    if (activeDb && job.jobId) {
      try {
        authoritativePropertyId = await resolveAuthoritativeJobPropertyId(activeDb, job.jobId);
      } catch {
        // Retain job.propertyId if present, or undefined
      }
    }

    // Server-owned trusted context (MUST override any model claims)
    const serverContext: TrustedServerContext = {
      aggregateType: 'job',
      aggregateId: job.jobId,
      propertyId: authoritativePropertyId,
      sourceId: job.homeownerId || job.userId || `usr_${job.jobId}`,
      sourceVersion: String(job.sourceVersion || '1'),
      pipelineVersion: job.pipelineVersion || INTELLIGENCE_PIPELINE_VERSION,
      modelVersion: job.modelVersion || 'gemini-2.5-flash',
      promptVersion: job.promptVersion || 'job_extraction_v8.1',
      schemaVersion: job.schemaVersion || INTELLIGENCE_SCHEMA_VERSION,
      generatedAt: new Date().toISOString(),
    };

    // Obtain untrusted AI candidate
    let rawCandidate = payload.rawCandidate ?? payload.rawAICandidate ?? job.rawCandidate ?? job.rawAICandidate;

    if (rawCandidate === undefined) {
      // Derive candidate through model extraction
      const derived = await jobIntelligenceService.deriveJobIntelligence(
        job,
        undefined,
        {
          firestoreDb: activeDb,
          provider: payload.provider || job.provider,
          persist: false,
        }
      );

      // Keep provenance truthful: use the model that actually ran, not the default fallback
      if (derived.extraction?.modelVersion) {
        serverContext.modelVersion = job.modelVersion || derived.extraction.modelVersion;
      }

      rawCandidate = (derived as any).rawCandidate || (derived as any).extraction?.structuredCandidate;
      if (!rawCandidate) {
        const evIds = derived.jobIntelligence.evidenceIds || [];
        rawCandidate = {
          domain: (derived.jobIntelligence.category || 'general').toLowerCase(),
          category: derived.jobIntelligence.category,
          component: derived.jobIntelligence.buildingComponent,
          observations: [
            {
              description: derived.jobIntelligence.observedProblem || 'Observed problem',
              component: derived.jobIntelligence.buildingComponent,
              evidenceIds: evIds.length > 0 ? evIds : ['ev_placeholder'],
            },
          ],
          inferences: [
            {
              hypothesis: derived.jobIntelligence.recommendedIntervention || 'Recommended intervention',
              confidence: derived.jobIntelligence.confidence?.overall ?? 0.85,
              supportingEvidenceIds: evIds.length > 0 ? evIds : ['ev_placeholder'],
              targetComponent: derived.jobIntelligence.buildingComponent,
            },
          ],
          evidenceIds: evIds,
          candidateConfidence: derived.jobIntelligence.confidence?.overall,
        };
      }
    }

    // MANDATORY AI CANDIDATE SECURITY BOUNDARY INVOCATION:
    // Untrusted AI Candidate -> Structural Validation -> Server Metadata -> Evidence Lineage -> Canonicalization -> Immutable Store
    const { canonical, persisted } = await processAICandidateToCanonical(
      rawCandidate,
      serverContext,
      {
        firestoreDb: activeDb,
        persistToStore: true,
      }
    );

    const summaryProjection = {
      jobId: canonical.aggregateId,
      propertyId: authoritativePropertyId || canonical.propertyId,
      currentVersionId: canonical.canonicalId,
      domain: canonical.domain,
      category: canonical.category || canonical.domain,
      buildingComponent: canonical.component || canonical.observations[0]?.component || '',
      observedProblem: canonical.problems?.[0]?.description || canonical.observations[0]?.description || '',
      extractedScope: canonical.interventions?.map((i) => i.description) || [],
      recommendedIntervention: canonical.interventions?.[0]?.description || '',
      evidenceIds: canonical.evidenceIds,
      confidence: canonical.confidence,
      provenance: canonical.provenance,
      pipelineVersion: canonical.pipelineVersion,
      updatedAt: canonical.generatedAt,
    };

    return {
      jobIntelligence: summaryProjection,
      canonical,
      eventId: `event_${canonical.canonicalId}`,
      versionId: canonical.canonicalId,
      persisted,
    };
  });

  intelligenceTaskQueue.registerHandler("property_rollup", async (task) => {
    const payload = (task.payload || {}) as any;
    const { property, historicalJobs } = payload;
    if (!property) throw new Error("Missing property payload for rollup");
    const activeDb = overrideDb || payload.db || payload.firestoreDb || (intelligenceTaskQueue as any).firestoreDb || db;
    
    const propId = typeof property === 'string' ? property : property.propertyId;
    let jobsToRollup = historicalJobs;
    if ((!jobsToRollup || jobsToRollup.length === 0) && activeDb) {
      try {
        jobsToRollup = await propertyIntelligenceService.getHistoricalJobsForProperty(propId, activeDb);
      } catch {
        jobsToRollup = [];
      }
    }

    const result = await propertyIntelligenceService.aggregatePropertyIntelligence(
      property,
      jobsToRollup || [],
      undefined,
      { firestoreDb: activeDb }
    );
    return { propertyIntelligence: result.propertyIntelligence, eventId: result.event.eventId, versionId: result.versionId };
  });

  intelligenceTaskQueue.registerHandler("predictive_maintenance", async (task) => {
    const payload = (task.payload || {}) as any;
    const activeDb = overrideDb || payload.db || payload.firestoreDb || (intelligenceTaskQueue as any).firestoreDb || db;
    if (!activeDb) {
      throw new Error("[PredictiveMaintenance Task] Firestore DB reference is required");
    }

    const targetPropertyId = payload.propertyId || task.aggregateId;
    if (!targetPropertyId) {
      throw new Error("[PredictiveMaintenance Task] Missing propertyId");
    }

    // Resolve authoritative propertyId from properties collection
    let authoritativePropertyId = targetPropertyId;
    try {
      const propSnap = await activeDb.collection("properties").doc(targetPropertyId).get();
      if (propSnap && propSnap.exists) {
        authoritativePropertyId = propSnap.data()?.propertyId || targetPropertyId;
      }
    } catch {
      // Retain targetPropertyId
    }

    const {
      componentType,
      predictionType,
      forecastStart,
      forecastEnd,
      likelihood,
      severity,
      rationale,
      evidenceIds,
      supportingConditionIds,
      supportingRiskIds,
      supportingJobIds,
      sourceJobId,
      sourceType,
      sourceId,
      confidence,
      provenance,
      isVerifiedServerAction,
      metadata,
      rawCandidate,
    } = payload;

    let effectiveInput: RecordPredictiveMaintenanceInput = {
      propertyId: authoritativePropertyId,
      componentType: componentType || 'roof',
      predictionType: predictionType || 'maintenance_due',
      forecastStart: forecastStart || new Date(Date.now() + 30 * 86400000).toISOString().slice(0, 10),
      forecastEnd: forecastEnd || new Date(Date.now() + 90 * 86400000).toISOString().slice(0, 10),
      likelihood,
      severity: severity || 'medium',
      rationale: rationale || 'Authoritative evidence-backed maintenance forecast',
      evidenceIds: Array.isArray(evidenceIds) ? evidenceIds : [],
      supportingConditionIds,
      supportingRiskIds,
      supportingJobIds,
      sourceJobId,
      sourceType,
      sourceId,
      confidence,
      provenance: provenance || {
        origin: 'manual_inspection',
        tenantId: 'tenant_default',
      },
      metadata,
    };

    if (rawCandidate && typeof rawCandidate === 'object') {
      // 1. Reject attempts to manufacture raw evidence or hijack system instructions
      if ('evidenceRegistryRecord' in rawCandidate || 'createEvidence' in rawCandidate || 'rawEvidence' in rawCandidate) {
        throw new AICandidateSecurityError('AI model output is strictly forbidden from creating raw evidence records');
      }

      // 2. Untrusted AI candidates can NEVER self-verify or override server-authoritative context
      const safeCandidate = { ...rawCandidate };
      delete (safeCandidate as any).propertyId;
      delete (safeCandidate as any).aggregateId;
      delete (safeCandidate as any).aggregateType;
      delete (safeCandidate as any).isVerifiedServerAction;
      delete (safeCandidate as any).verified;
      delete (safeCandidate as any).maintenanceId;

      if (Array.isArray(safeCandidate.evidenceIds)) {
        effectiveInput.evidenceIds = safeCandidate.evidenceIds;
      }
      if (safeCandidate.componentType) {
        effectiveInput.componentType = safeCandidate.componentType;
      }
      if (safeCandidate.forecastStart) {
        effectiveInput.forecastStart = safeCandidate.forecastStart;
      }
      if (safeCandidate.forecastEnd) {
        effectiveInput.forecastEnd = safeCandidate.forecastEnd;
      }
      if (safeCandidate.rationale || safeCandidate.description) {
        effectiveInput.rationale = safeCandidate.rationale || safeCandidate.description;
      }
      if (safeCandidate.predictionType) {
        effectiveInput.predictionType = safeCandidate.predictionType;
      }
      if (safeCandidate.likelihood !== undefined) {
        effectiveInput.likelihood = safeCandidate.likelihood;
      }
      if (safeCandidate.severity) {
        effectiveInput.severity = safeCandidate.severity;
      }
    }

    const service = new PredictiveMaintenanceService({ firestoreDb: activeDb });
    const assessment = await service.recordMaintenancePrediction(effectiveInput, {
      firestoreDb: activeDb,
      isVerifiedServerAction: rawCandidate ? false : !!isVerifiedServerAction,
    });

    return {
      success: true,
      maintenanceId: assessment.maintenanceId,
      contentHash: assessment.contentHash,
      assessment,
    };
  });

  intelligenceTaskQueue.registerHandler("property_passport", async (task) => {
    const payload = (task.payload || {}) as any;
    const activeDb = overrideDb || payload.db || payload.firestoreDb || (intelligenceTaskQueue as any).firestoreDb || db;
    if (!activeDb) {
      throw new Error("[PropertyPassport Task] Firestore DB reference is required");
    }

    const targetPropertyId = payload.propertyId || task.aggregateId;
    if (!targetPropertyId) {
      throw new Error("[PropertyPassport Task] Missing propertyId");
    }

    const { provenance, isVerifiedServerAction } = payload;
    const input: GeneratePropertyPassportInput = {
      propertyId: targetPropertyId,
      provenance,
    };

    const service = new PropertyPassportService({ firestoreDb: activeDb });
    const passport = await service.generatePropertyPassport(input, {
      firestoreDb: activeDb,
      isVerifiedServerAction: !!isVerifiedServerAction,
    });

    return {
      success: true,
      propertyId: passport.propertyId,
      snapshotId: passport.provenance.snapshotId,
      contentHash: passport.provenance.contentHash,
      passport,
    };
  });

  intelligenceTaskQueue.registerHandler("buyer_intelligence", async (task) => {
    const payload = (task.payload || {}) as any;
    const activeDb = overrideDb || payload.db || payload.firestoreDb || (intelligenceTaskQueue as any).firestoreDb || db;
    if (!activeDb) {
      throw new Error("[BuyerIntelligence Task] Firestore DB reference is required");
    }

    const targetPropertyId = payload.propertyId || task.aggregateId;
    if (!targetPropertyId) {
      throw new Error("[BuyerIntelligence Task] Missing propertyId");
    }

    const { provenance, isVerifiedServerAction, requestingUserRole } = payload;
    const input: GenerateBuyerIntelligenceInput = {
      propertyId: targetPropertyId,
      provenance,
      requestingUserRole,
    };

    const service = new BuyerIntelligenceService({ firestoreDb: activeDb });
    const assessment = await service.generateBuyerIntelligence(input, {
      firestoreDb: activeDb,
      isVerifiedServerAction: !!isVerifiedServerAction,
    });

    return {
      success: true,
      propertyId: assessment.propertyId,
      assessmentId: assessment.provenance.assessmentId,
      contentHash: assessment.provenance.contentHash,
      assessment,
    };
  });
}

const configCache = new Map<string, any>();
const cacheUnsubscribers = new Map<string, () => void>();

async function getCachedConfig(docId: string): Promise<any> {
  // Return instantly from memory cache if already registered and loaded
  if (configCache.has(docId)) {
    return configCache.get(docId) ?? null;
  }

  // If db exists and we don't have a listener, set up a real-time listener
  if (db) {
    if (!cacheUnsubscribers.has(docId)) {
      await new Promise<void>((resolve) => {
        let isResolved = false;
        try {
          const unsub = db!.collection("platform_config").doc(docId).onSnapshot(
            (docSnap) => {
              const data = docSnap.exists ? docSnap.data() : null;
              configCache.set(docId, data);
              if (docId === "global") {
                invalidateMaintenanceCache(Boolean(data?.maintenanceMode === true));
              }
              if (!isResolved) {
                isResolved = true;
                resolve();
              }
            },
            (error: any) => {
              const msg = error?.message || String(error);
              if (error?.code !== 7 && !msg.includes("7") && !msg.includes("PERMISSION_DENIED") && !msg.includes("Missing or insufficient permissions") && !msg.includes("UNAUTHENTICATED") && !msg.includes("Could not load the default credentials")) {
                console.error(`Real-time config listener error for ${docId}:`, error);
              }
              if (!isResolved) {
                isResolved = true;
                resolve();
              }
            }
          );
          cacheUnsubscribers.set(docId, unsub);
        } catch (err: any) {
          const msg = err?.message || String(err);
          if (err?.code !== 7 && !msg.includes("7") && !msg.includes("PERMISSION_DENIED") && !msg.includes("Missing or insufficient permissions") && !msg.includes("UNAUTHENTICATED") && !msg.includes("Could not load the default credentials")) {
            console.error(`Failed to register real-time config listener for ${docId}:`, err);
          }
          isResolved = true;
          resolve();
        }
      });
    }
    return configCache.get(docId) ?? null;
  }

  return null;
}

// Scheduled task: Daily Profitability Aggregation
async function runDailyAggregation() {
  if (!db) return;
  if (await isMaintenanceModeActive({ db })) {
    console.log("[Maintenance] Daily aggregation skipped (maintenance mode active).");
    return;
  }
  console.log("Running daily profitability aggregation...");
  try {
    // Only fetch tradespeople
    const usersSnapshot = await db.collection("users")
      .where("role", "==", "tradesperson")
      .get();
    
    for (const userDoc of usersSnapshot.docs) {
      const uid = userDoc.id;
      
      // Calculate Revenue
      let totalRevenue = 0;
      const quotesSnapshot = await db.collectionGroup("quotes")
        .where("tradespersonId", "==", uid)
        .where("status", "==", "accepted")
        .get();
      quotesSnapshot.forEach(doc => { totalRevenue += doc.data().amount || 0; });

      // Calculate Spend
      let totalSpend = 0;
      let shopSavings = 0;
      const ordersSnapshot = await db.collection("shop_orders")
        .where("userId", "==", uid)
        .get();
      ordersSnapshot.forEach(doc => { 
        const orderData = doc.data();
        totalSpend += orderData.totalAmount || 0;
        shopSavings += orderData.savingsAmount || 0; // Track shop-specific savings
      });

      try {
        await db.collection("user_profitability_daily").doc(uid).set({
          totalRevenue,
          totalSpend,
          shopSavings,
          orderCount: ordersSnapshot.size,
          netProfit: totalRevenue - totalSpend,
          updatedAt: admin.firestore.FieldValue.serverTimestamp()
        }, { merge: true });
      } catch (e: any) {
        const msg = e?.message || String(e);
        if (!msg.includes("PERMISSION_DENIED") && !msg.includes("UNAUTHENTICATED") && !msg.includes("Could not load the default credentials")) {
          console.error(`Error updating profitability for ${uid}:`, e);
        }
      }
    }
    console.log("Daily profitability aggregation completed.");
  } catch (error: any) {
    const msg = error?.message || String(error);
    if (!msg.includes("PERMISSION_DENIED") && !msg.includes("UNAUTHENTICATED") && !msg.includes("Could not load the default credentials")) {
      console.error("Error in daily aggregation:", error);
    }
  }
}

// Distributed Cron Lease Locking Helper (Fail-Closed + Heartbeat Fencing)
async function acquireCronLock(jobName: string, lockDurationMs: number = 60000): Promise<boolean> {
  const res = await acquireSchedulerLock(db, jobName, lockDurationMs);
  return res.acquired;
}

// AT-07: Self-healing runtime readiness gate (fail-closed in production when preflight/DB probe fails)
const runtimeReadinessGate = createRuntimeReadinessGate({
  getDb: () => db,
});

async function runWithSchedulerLease<T>(
  jobName: string,
  lockDurationMs: number,
  work: (leaseCtx: { isFenced: () => boolean }) => Promise<T>
): Promise<{ acquired: boolean; fencedOut: boolean; reason?: string; result?: T }> {
  if (runtimeReadinessGate.shouldPauseSchedulers()) {
    return { acquired: false, fencedOut: false, reason: "runtime_readiness_not_ready" };
  }
  const lease = await acquireSchedulerLock(db, jobName, lockDurationMs);
  if (!lease.acquired || !lease.leaseToken) {
    return { acquired: false, fencedOut: false, reason: lease.reason || "lock_unavailable" };
  }

  let fencedOut = false;
  const heartbeatEveryMs = Math.max(2000, Math.floor(lockDurationMs / 3));
  const timer = setInterval(async () => {
    const hb = await renewSchedulerLeaseHeartbeat(db, jobName, lease.leaseToken, lockDurationMs);
    if (!hb.renewed && hb.fencedOut) {
      fencedOut = true;
      console.warn(`[SchedulerLease] Worker '${jobName}' fenced out (${hb.reason}); stopping iteration.`);
    }
  }, heartbeatEveryMs);
  if (typeof (timer as any).unref === "function") {
    (timer as any).unref();
  }

  try {
    const result = await work({ isFenced: () => fencedOut });
    return { acquired: true, fencedOut, result };
  } finally {
    clearInterval(timer);
    await releaseSchedulerLock(db, jobName, lease.leaseToken);
  }
}

// Scheduled task: Process SMS Queue (AT-ADMIN-OPS-03 strict Twilio config gate)
async function processSmsQueue() {
  const maintenanceActive = db ? await isMaintenanceModeActive({ db }) : false;
  if (maintenanceActive) {
    console.log("[Maintenance] SMS queue processing paused (maintenance mode active).");
  }
  return await processSmsQueueCommand({
    db,
    env: process.env,
    twilioFactory: (sid, token) => twilio(sid, token) as any,
    maintenanceActive,
  });
}

// Scheduled task: Background Orchestration for Automated Driver Payouts (AT-ADMIN-AUDIT-02)
async function runDriverPayoutOrchestration(initiatedBy?: {
  uid: string;
  email?: string;
  triggerSource?: "manual_admin" | "cron" | "approval_execution";
  reason?: string;
  approvalRequestId?: string;
}) {
  if (!db) return { success: false, error: "Firebase not initialized" };
  if (await isMaintenanceModeActive({ db })) {
    console.log("[Maintenance] Driver payout orchestration paused (maintenance mode active).");
    return { success: false, pausedByMaintenance: true, processed: 0 };
  }
  let stripe: any = null;
  try {
    stripe = getStripe();
  } catch (e) {
    console.warn("Stripe missing in orchestrator. Running in mock/verification mode.");
  }

  return await executeDriverPayoutOrchestrationCommand({
    db,
    stripeClient: stripe,
    initiatedBy: initiatedBy || {
      uid: "system_cron",
      email: "cron@anytrader.internal",
      triggerSource: "cron",
      reason: "Scheduled driver payout orchestration",
    },
    logger: console,
  });
}

// Scheduled task: Consultancy Recurring Session Creator (AT-CONS-SCHED-01 real worker + error propagation)
async function runConsultancyRecurringSessionCreator() {
  const maintenanceActive = db ? await isMaintenanceModeActive({ db }) : false;
  if (maintenanceActive) {
    console.log("[Maintenance] Consultancy recurring session creator paused (maintenance mode active).");
  }
  return await runConsultancyRecurringSessionCreatorCommand(db, { maintenanceActive });
}

// Scheduled task: Consultancy Match Score Recalculator (AT-CONS-SCHED-01 real worker + error propagation)
async function runConsultancyScoreRecalculator() {
  const maintenanceActive = db ? await isMaintenanceModeActive({ db }) : false;
  if (maintenanceActive) {
    console.log("[Maintenance] Consultancy match score recalculator paused (maintenance mode active).");
  }
  return await runConsultancyScoreRecalculatorCommand(db, { maintenanceActive });
}

// Scheduled task: Autonomous Compliance Guardian Audit (Toggle-Gated & Real Firestore Counts)
async function runComplianceGuardianAudit() {
  if (!db) return;
  if (await isMaintenanceModeActive({ db })) {
    console.log("[Maintenance] Compliance Guardian audit paused (maintenance mode active).");
    return;
  }
  if (!(await isAiAgentEnabledServer(db, "complianceGuardianEnabled"))) {
    console.log("[AiAgentOps] Compliance Guardian cron skipped (disabled in Admin Master Toggles).");
    return;
  }
  console.log("🤖 Running Compliance Guardian audit...");
  const startedAt = Date.now();
  try {
    const [tradersSnap, propertiesSnap] = await Promise.all([
      db.collection("users").where("role", "==", "tradesperson").limit(500).get(),
      db.collection("properties").limit(500).get(),
    ]);
    const unverifiedTraders = tradersSnap.docs.filter((d) => !d.data().idVerified && !d.data().verifiedTrader).length;
    const autoDispatchAlerts: Array<{
      entityId: string;
      targetUserId: string;
      entityName: string;
      certificateType: string;
      recommendedAction: string;
      propertyId?: string;
    }> = [];

    const expiringGasSafe = tradersSnap.docs.filter((d) => {
      const data = d.data() || {};
      const exp = data.gasSafeExpiry;
      const isDue = Boolean(exp && Date.parse(exp) - Date.now() <= 30 * 86_400_000);
      if (isDue) {
        autoDispatchAlerts.push({
          entityId: d.id,
          targetUserId: d.id,
          entityName: data.businessName || data.name || "Tradesperson",
          certificateType: "gas_safe",
          recommendedAction: `Your Gas Safe registration expires on ${String(exp).slice(0, 10)}. Upload your renewed certificate in Profile → Verification to keep receiving gas & heating leads.`,
        });
      }
      return isDue;
    }).length;

    const expiringCp12 = propertiesSnap.docs.filter((d) => {
      const data = d.data() || {};
      const exp = data.cp12Expiry;
      const isDue = Boolean(exp && Date.parse(exp) - Date.now() <= 30 * 86_400_000);
      if (isDue) {
        const ownerUid = data.ownerId || data.userId || data.landlordId || data.homeownerId || "";
        if (ownerUid) {
          autoDispatchAlerts.push({
            entityId: d.id,
            targetUserId: ownerUid,
            entityName: data.name || data.addressLine1 || "Property",
            certificateType: "cp12",
            propertyId: d.id,
            recommendedAction: `CP12 Gas Safety certificate for ${data.name || data.addressLine1 || "your property"} expires on ${String(exp).slice(0, 10)}. Book a Gas Safe inspection to stay compliant.`,
          });
        }
      }
      return isDue;
    }).length;

    const autoDispatchResult = await runAutoComplianceDispatchesIfEnabled(db, autoDispatchAlerts);
    const latencyMs = Math.max(1, Date.now() - startedAt);

    await db.collection("ai_agent_audit_logs").add({
      agentType: "compliance_guardian",
      action: "AUTONOMOUS_CRON_AUDIT",
      details: `Audited ${propertiesSnap.size} properties (${expiringCp12} CP12 due <=30d) and ${tradersSnap.size} traders (${unverifiedTraders} unverified, ${expiringGasSafe} Gas Safe due <=30d). Auto-dispatched ${autoDispatchResult.dispatchedCount} reminder(s).`,
      metrics: {
        propertiesAudited: propertiesSnap.size,
        expiringCp12,
        tradersAudited: tradersSnap.size,
        unverifiedTraders,
        expiringGasSafe,
        autoDispatchedCount: autoDispatchResult.dispatchedCount,
        skippedCooldownCount: autoDispatchResult.skippedCooldownCount,
      },
      latencyMs,
      tokensUsed: 0,
      modelUsed: "deterministic_cron",
      timestamp: new Date().toISOString(),
      status: "success",
      triggerSource: "autonomous_cron"
    });
  } catch (e: any) {
    const msg = e?.message || String(e);
    if (!msg.includes("PERMISSION_DENIED") && !msg.includes("UNAUTHENTICATED") && !msg.includes("Could not load the default credentials")) {
      console.warn("Compliance guardian audit error:", e);
    }
  }
}

// Scheduled task: Autonomous Sentinel Guard Anomaly Scan (Toggle-Gated & Real Firestore Telemetry)
async function runSentinelAnomalyScan() {
  if (!db) return;
  if (await isMaintenanceModeActive({ db })) {
    console.log("[Maintenance] Sentinel Guard anomaly scan paused (maintenance mode active).");
    return;
  }
  if (!(await isAiAgentEnabledServer(db, "sentinelGuardEnabled"))) {
    console.log("[AiAgentOps] Sentinel Guard cron skipped (disabled in Admin Master Toggles).");
    return;
  }
  console.log("🛡️ Running Sentinel Guard anomaly check...");
  const startedAt = Date.now();
  try {
    const usersSnap = await db.collection("users").limit(500).get();
    const phoneCounts: Record<string, number> = {};
    const disposableDomains = new Set(["mailinator.com", "tempmail.com", "10minutemail.com", "guerrillamail.com", "trashmail.com"]);
    let disposableEmailCount = 0;

    usersSnap.docs.forEach((d) => {
      const u = d.data() || {};
      const emailDomain = typeof u.email === "string" ? u.email.split("@")[1]?.toLowerCase() : "";
      if (emailDomain && disposableDomains.has(emailDomain)) disposableEmailCount++;
      const phone = typeof (u.phone || u.phoneNumber) === "string" ? (u.phone || u.phoneNumber).replace(/\s+/g, "") : "";
      if (phone.length > 5) {
        phoneCounts[phone] = (phoneCounts[phone] || 0) + 1;
      }
    });

    const duplicatePhoneClusters = Object.values(phoneCounts).filter((c) => c > 1).length;
    const latencyMs = Math.max(1, Date.now() - startedAt);

    await db.collection("ai_agent_audit_logs").add({
      agentType: "sentinel_guard",
      action: "AUTONOMOUS_ANOMALY_SCAN",
      details: `Scanned ${usersSnap.size} user accounts: ${duplicatePhoneClusters} duplicate phone cluster(s), ${disposableEmailCount} disposable email(s).`,
      metrics: {
        scannedUsers: usersSnap.size,
        duplicatePhoneClusters,
        disposableEmailCount,
      },
      latencyMs,
      tokensUsed: 0,
      modelUsed: "deterministic_cron",
      timestamp: new Date().toISOString(),
      status: "success",
      triggerSource: "autonomous_cron"
    });
  } catch (e: any) {
    const msg = e?.message || String(e);
    if (!msg.includes("PERMISSION_DENIED") && !msg.includes("UNAUTHENTICATED") && !msg.includes("Could not load the default credentials")) {
      console.warn("Sentinel anomaly scan error:", e);
    }
  }
}

// Priority 2 Scheduled Task: Toggle-Gated Live UK Weather Demand Surge Cron
async function runDemandSurgeWeatherCron() {
  if (!db) return { skipped: true, reason: "no_db" };
  if (await isMaintenanceModeActive({ db })) return { skipped: true, reason: "maintenance_mode" };
  if (!(await isAiAgentEnabledServer(db, "demandSurgePredictorEnabled"))) {
    return { skipped: true, reason: "agent_disabled" };
  }
  const scanRes = await executeServerAgentScan(db, "demand_surge", {
    region: "UK Wide",
    weatherCondition: "LIVE_UK_WEATHER",
    _triggerSource: "autonomous_cron",
  });
  if (scanRes.data?.severity === "emergency" || scanRes.data?.severity === "warning") {
    await db.collection("security_alerts").add({
      type: "weather_demand_surge",
      severity: scanRes.data.severity === "emergency" ? "high" : "medium",
      message: `Live UK Weather Surge (${scanRes.data.severity}): ${scanRes.data.activeWeatherAlert}. Review Admin → Demand Surge to alert tradespeople.`,
      resolved: false,
      createdAt: new Date().toISOString(),
    });
  }
  return { executed: true, severity: scanRes.data?.severity || "info" };
}

// Priority 2 Scheduled Task: Toggle-Gated Daily Trader Churn Scan
async function runTraderChurnDailyCron() {
  if (!db) return { skipped: true, reason: "no_db" };
  if (await isMaintenanceModeActive({ db })) return { skipped: true, reason: "maintenance_mode" };
  if (!(await isAiAgentEnabledServer(db, "traderChurnPredictorEnabled"))) {
    return { skipped: true, reason: "agent_disabled" };
  }
  const scanRes = await executeServerAgentScan(db, "trader_churn", {
    _triggerSource: "autonomous_cron",
  });
  return { executed: true, highRiskCount: Number(scanRes.data?.highRiskCount || 0) };
}

// Priority 2 Scheduled Task: Toggle-Gated Daily Platform Diagnostics Scan
async function runPlatformDiagnosticsDailyCron() {
  if (!db) return { skipped: true, reason: "no_db" };
  if (await isMaintenanceModeActive({ db })) return { skipped: true, reason: "maintenance_mode" };
  if (!(await isAiAgentEnabledServer(db, "selfHealingDiagnosticsEnabled"))) {
    return { skipped: true, reason: "agent_disabled" };
  }
  const scanRes = await executeServerAgentScan(db, "platform_diagnostics", {
    _triggerSource: "autonomous_cron",
  });
  return {
    executed: true,
    measuredFirestoreLatencyMs: scanRes.data?.measuredFirestoreLatencyMs ?? null,
    findingsCount: Array.isArray(scanRes.data?.diagnostics) ? scanRes.data.diagnostics.length : 0,
  };
}

// In-process Background Schedulers Starter
const startBackgroundSchedulers = () => {
  if (process.env.DISABLE_IN_PROCESS_CRON === "true") {
    console.log("In-process background cron schedulers disabled (external Cloud Scheduler mode active).");
    return;
  }

  // 1. Run SMS processor every minute
  cron.schedule("* * * * *", async () => {
    await runWithSchedulerLease("sms_queue", 45000, async () => processSmsQueue());
  });

  // 1b. Run 4-tier WhatsApp offline fallback processor every minute (45s unread check + 5-min cooldown)
  cron.schedule("* * * * *", async () => {
    await runWithSchedulerLease("whatsapp_fallback_queue", 30000, async () =>
      processWhatsAppFallbackQueue(db)
    );
  });

  // 2. Schedule: 00:30 every day for profitability aggregation
  cron.schedule("30 0 * * *", async () => {
    await runWithSchedulerLease("daily_aggregation", 300000, async () => runDailyAggregation());
  });

  // 3. Schedule: 01:00 every day for driver payouts
  cron.schedule("0 1 * * *", async () => {
    await runWithSchedulerLease("driver_payouts", 300000, async () => runDriverPayoutOrchestration());
  });

  // 4. Schedule: 02:00 every day for recurring sessions
  cron.schedule("0 2 * * *", async () => {
    await runWithSchedulerLease("recurring_sessions", 300000, async () => runConsultancyRecurringSessionCreator());
  });

  // 5. Schedule: 02:30 every day for matching scores
  cron.schedule("30 2 * * *", async () => {
    await runWithSchedulerLease("match_scores", 300000, async () => runConsultancyScoreRecalculator());
  });

  // 6. 06:00 Daily Compliance Guardian Audit
  cron.schedule("0 6 * * *", async () => {
    await runWithSchedulerLease("compliance_audit", 300000, async () => runComplianceGuardianAudit());
  });

  // 7. Every 2 hours Sentinel Anomaly Scan
  cron.schedule("0 */2 * * *", async () => {
    await runWithSchedulerLease("sentinel_scan", 300000, async () => runSentinelAnomalyScan());
  });

  // 8. Every 2 hours Continuous Refund Aggregate Drift Reconciliation (AT-PAY-07)
  cron.schedule("15 */2 * * *", async () => {
    await runWithSchedulerLease("refund_reconciliation", 180000, async () =>
      reconcilePaymentRefundAggregates(db, getOptionalStripeClient())
    );
  });

  // 9. Every 30 minutes Stale Stripe Checkout Intent Sweeper (AT-PAY-15)
  cron.schedule("*/30 * * * *", async () => {
    await runWithSchedulerLease("sweep_payment_intents", 120000, async () =>
      sweepStaleCheckoutIntents({ db, stripeClient: getOptionalStripeClient() })
    );
  });

  // 10. Every 15 minutes Publish Mature Cooling-Off Reviews
  cron.schedule("*/15 * * * *", async () => {
    await runWithSchedulerLease("cooling_off_reviews", 120000, async () =>
      publishMatureCoolingOffReviewsCommand(db)
    );
  });

  // 11. Every 15 minutes Low-Quote Lead Wave 2 Radius Expansion + Deferred Priority Offers Push Dispatch + 15-Min Emergency Upgrade Nudge
  cron.schedule("*/15 * * * *", async () => {
    await runWithSchedulerLease("lead_wave_expansion", 60000, async () => {
      const pushDispatch = (payload: any) => dispatchAuthoritativeFcmPush(db!, getFirebaseMessagingClient(), payload);
      await dispatchDeferredExclusiveWindowPushes({
        db,
        maxJobsPerRun: 25,
        dispatchFcmPush: pushDispatch,
      });
      await notifyFifteenMinEmergencyUpgradeOffers({
        db,
        maxJobsPerRun: 25,
        dispatchFcmPush: pushDispatch,
      });
      return expandLowQuoteJobsWave2({
        db,
        extraRadiusMiles: 10,
        maxJobsPerRun: 25,
        dispatchFcmPush: pushDispatch,
      });
    });
  });

  // 12. Daily 09:00 Site Visit Overdue Invoice Reminders (parity with POST /api/cron/site-visit-overdue-reminders)
  cron.schedule("0 9 * * *", async () => {
    await runWithSchedulerLease("site_visit_overdue_reminders", 120000, async () =>
      runSiteVisitOverdueRemindersCron({
        db,
        originUrl: process.env.APP_URL || process.env.PUBLIC_APP_URL || "https://anytrader.app",
      })
    );
  });

  // 13. Every 6 hours Auto-Train Built-In AnyTrader AI Bot on Consented Platform Data
  cron.schedule("20 */6 * * *", async () => {
    await runWithSchedulerLease("bot_auto_training", 180000, async () => {
      botAutoTrainingEngine.setFirestoreDb(db);
      return botAutoTrainingEngine.runAutoTrainingCycle("scheduled_cron", false);
    });
  });

  // 14. Every 6 hours Live UK Weather Demand Surge Check (skipped at £0 when toggled OFF)
  cron.schedule("30 */6 * * *", async () => {
    await runWithSchedulerLease("demand_surge_weather", 180000, async () => runDemandSurgeWeatherCron());
  });

  // 15. Daily 07:00 Trader Churn & Retention Scan (skipped at £0 when toggled OFF)
  cron.schedule("0 7 * * *", async () => {
    await runWithSchedulerLease("trader_churn_daily", 180000, async () => runTraderChurnDailyCron());
  });

  // 16. Daily 07:30 Platform Diagnostics & Supply Gap Probe (skipped at £0 when toggled OFF)
  cron.schedule("30 7 * * *", async () => {
    await runWithSchedulerLease("platform_diagnostics_daily", 180000, async () => runPlatformDiagnosticsDailyCron());
  });

  // 17. Hourly (minute 05): Supply Network Phase 2 — 24-Hour Pre-Start Site Readiness Check
  cron.schedule("5 * * * *", async () => {
    await runWithSchedulerLease("bom_site_readiness", 120000, async () =>
      runPreStartSiteReadinessCheckCron(db)
    );
  });

  // 18. Hourly (minute 35): Supply Network Phase 2/3 — 24-Hour Inspection Window Auto-Release & Partner Payouts
  cron.schedule("35 * * * *", async () => {
    await runWithSchedulerLease("bom_escrow_auto_release", 120000, async () =>
      runBomEscrowAutoReleaseCron(db, new Date(), process.env.STRIPE_SECRET_KEY ? getStripe() : null)
    );
  });

  // 19. Daily 04:15 UTC: Refresh Top-6 Quick-Fill Job Pills from real platform searches & jobs (£0 LLM cost)
  cron.schedule("15 4 * * *", async () => {
    await runWithSchedulerLease("refresh_quick_fill_pills", 120000, async () =>
      refreshDailyQuickFillPillsCommand(db, { triggeredBy: "daily_cron" })
    );
  });

  // 20. Every 15 minutes: Reconcile stale/uncertain provider payout attempts against Stripe (AT-02)
  cron.schedule("*/15 * * * *", async () => {
    await runWithSchedulerLease("reconcile_stale_payouts", 120000, async () =>
      reconcileStaleProviderPayoutsCommand({
        db,
        stripeClient: getOptionalStripeClient(),
      })
    );
  });
};

const getFirebaseMessagingClient = () => {
  try {
    if (admin.apps.length > 0 && typeof admin.messaging === "function") {
      return admin.messaging();
    }
  } catch {
    // Unconfigured FCM environment — strict gate handles honestly
  }
  return null;
};

// Decoupled Matching Engine Cycle Execution
async function runMatchingCycle(leaseCtx?: { isFenced: () => boolean }) {
  if (!db) return;
  if (leaseCtx?.isFenced()) return;
  if (await isMaintenanceModeActive({ db })) {
    console.log("[Maintenance] Matching cycle paused (maintenance mode active).");
    return;
  }
  try {
    console.log("Polling trader_notifications...");
      
      // Use a try-catch for the specific collection query
      let snapshot;
      try {
        snapshot = await db.collection("trader_notifications")
          .where("processed", "==", false)
          .get();
      } catch (err: any) {
        if (err.code === 5 || err.message?.includes('NOT_FOUND')) {
          console.info("trader_notifications collection not found (expected if empty).");
        } else if (err.code === 7 || err.message?.includes('PERMISSION_DENIED')) {
          console.warn("Matching System: Permission Denied. Skipping this iteration.");
        } else {
          console.error("Error querying trader_notifications:", err);
        }
        return; 
      }
        
      if (snapshot.docs.length > 0) {
        console.log(`Found ${snapshot.docs.length} notifications.`);
      }

      // Fetch global config for monetization check
      let globalConfig: any = { paywallEnabled: true };
      try {
        const cachedGlobal = await getCachedConfig("global");
        if (cachedGlobal) {
          globalConfig = cachedGlobal;
        }
      } catch (err) {
        console.error("Error fetching global config:", err);
      }
      
      // 3. AnyRoller Unified 3-Wave Hybrid Fairness Dispatch & Expired-Offer Sweep
      try {
        const cachedRides = await getCachedConfig("rides");
        const maxDailyDriverHours =
          cachedRides && Number(cachedRides.maxDailyDriverHours) > 0
            ? Number(cachedRides.maxDailyDriverHours)
            : 12;
        const exclusiveTimeoutMs =
          cachedRides && Number(cachedRides.dispatchTimeoutSeconds) >= 5
            ? Math.min(60, Number(cachedRides.dispatchTimeoutSeconds)) * 1000
            : 15_000;
        const radiusMiles =
          cachedRides && Number(cachedRides.dispatchRadiusMiles) >= 1
            ? Math.min(50, Number(cachedRides.dispatchRadiusMiles))
            : 15;

        const cycleStats = await runFairnessDispatchCycle({
          db,
          messagingClient: getFirebaseMessagingClient(),
          maxDailyDriverHours,
          exclusiveTimeoutMs,
          radiusMiles,
          isFenced: () => Boolean(leaseCtx?.isFenced()),
        });
        if (
          cycleStats.expiredReclaimed > 0 ||
          cycleStats.dispatchedExclusive > 0 ||
          cycleStats.dispatchedBroadcast > 0
        ) {
          console.log(
            `[AnyRoller Fairness Engine] reclaimed=${cycleStats.expiredReclaimed} exclusive=${cycleStats.dispatchedExclusive} broadcast=${cycleStats.dispatchedBroadcast}`
          );
        }
      } catch (err) {
        console.error("Error in Fairness Dispatch Engine:", err);
      }
      
      // Unified AnyTrader Lead Distribution Bridge (replaces legacy unverified 2-char postcode loop)
      const messagingClientForCycle = getFirebaseMessagingClient();
      const dispatchFcmForCycle = (payload: {
        recipientId: string;
        title: string;
        body: string;
        channelId: string;
        eventType: string;
        data: Record<string, string>;
      }) => dispatchAuthoritativeFcmPush(db!, messagingClientForCycle, payload);

      for (const doc of snapshot.docs) {
        if (leaseCtx?.isFenced()) break;
        const notification = doc.data() || {};
        if (notification.jobId) {
          try {
            await distributeJobLeadsAuthoritative({
              db,
              jobId: String(notification.jobId),
              maxRecipients: 25,
              wave: 1,
              dispatchFcmPush: dispatchFcmForCycle,
            });
          } catch (err) {
            console.error(`Error distributing leads for legacy notification ${doc.id}:`, err);
          }
        }

        // Mark as processed
        try {
          await doc.ref.update({ processed: true });
        } catch (err) {
          console.error("Error marking notification as processed:", err);
        }
      }

      // Deferred Priority Offers Push Dispatch + Dynamic Wave 2 Radius Expansion (throttled to once every 5 minutes inside matching cycle)
      const nowMsForWave2 = Date.now();
      const lastWave2RunMs = (globalThis as any).__anytraderLastWave2RunMs || 0;
      if (!leaseCtx?.isFenced() && nowMsForWave2 - lastWave2RunMs >= 5 * 60 * 1000) {
        (globalThis as any).__anytraderLastWave2RunMs = nowMsForWave2;
        await dispatchDeferredExclusiveWindowPushes({
          db,
          nowMs: nowMsForWave2,
          maxJobsPerRun: 20,
          dispatchFcmPush: dispatchFcmForCycle,
        }).catch((err) => console.warn("Deferred Priority Offers push dispatch warning:", err));
        await expandLowQuoteJobsWave2({
          db,
          nowMs: nowMsForWave2,
          extraRadiusMiles: 10,
          maxJobsPerRun: 15,
          dispatchFcmPush: dispatchFcmForCycle,
        }).catch((err) => console.warn("Wave 2 low-quote expansion warning:", err));
      }
  } catch (error: any) {
    const msg = error?.message || String(error);
    if (!msg.includes("PERMISSION_DENIED") && !msg.includes("UNAUTHENTICATED")) {
      console.error("Error in matching logic cycle:", error);
    }
  }
}

// Matching logic listener starter
const startMatchingSystem = async () => {
  if (!db) {
    console.error("Firebase not initialized, matching system disabled.");
    return;
  }
  if (process.env.DISABLE_IN_PROCESS_CRON === "true") {
    console.log("In-process matching system worker disabled (external Cloud Scheduler / Cloud Run Job mode active).");
    return;
  }
  console.log("Starting server-side matching system loop...");
  setInterval(async () => {
    await runWithSchedulerLease("matching_system", 12000, async (leaseCtx) => {
      await runMatchingCycle(leaseCtx);
    });
  }, 10000);
};

// Stripe initialization
let stripeClient: Stripe | null = null;
function getStripe(): Stripe {
  if (!stripeClient) {
    const key = process.env.STRIPE_SECRET_KEY;
    if (!key) {
      throw new Error('STRIPE_SECRET_KEY environment variable is required');
    }
    stripeClient = new Stripe(key, { apiVersion: '2025-02-24.acacia' });
  }
  return stripeClient;
}

function getOptionalStripeClient(): Stripe | undefined {
  try {
    return getStripe();
  } catch {
    return undefined;
  }
}

// --- Authentication Middlewares ---
async function verifyTokenSafely(token: string) {
  return verifyFirebaseIdTokenWithRevocation(token, {
    adminAuth: admin.auth(),
    getDb: () => db || (admin.apps.length > 0 ? admin.firestore() : null),
  });
}

/**
 * Server-authoritative check verifying if a caller holds administrator privileges.
 * Strictly trusts ONLY server-controlled evidence:
 * 1. Firebase Custom User Claims (admin: true, isAdmin: true)
 * 2. Firestore 'admins' collection record (admins/{uid})
 * Untrusted client fields or user document 'role' fields are strictly ignored to prevent privilege escalation.
 */
export async function checkIsAdmin(user: any): Promise<boolean> {
  if (!user || !user.uid) return false;

  // Check Firestore admins/{uid} suspension state whenever database is available
  let adminDocData: Record<string, any> | null = null;
  if (db) {
    try {
      const adminDoc = await db.collection("admins").doc(user.uid).get();
      if (adminDoc.exists) {
        adminDocData = adminDoc.data() || {};
        if (
          adminDocData.isDisabled === true ||
          adminDocData.isSuspended === true ||
          String(adminDocData.status || "").trim().toLowerCase() === "suspended"
        ) {
          return false;
        }
      }
    } catch (dbErr: any) {
      const msg = dbErr?.message || String(dbErr);
      if (
        !msg.includes("PERMISSION_DENIED") &&
        !msg.includes("UNAUTHENTICATED") &&
        !msg.includes("Could not load the default credentials") &&
        dbErr?.code !== 7
      ) {
        console.warn("[Admin Check Warning] Firestore fallback lookup failed due to permissions/network:", dbErr);
      }
    }
  }

  // 1. Primary check: Firebase Custom User Claims (server-minted only)
  if (user.admin === true || user.isAdmin === true) {
    return true;
  }

  // 2. Secondary check: Server-authoritative admins collection (strictly excluding ecosystem_manager)
  if (adminDocData) {
    if (String(adminDocData.role || "").trim().toLowerCase() === "ecosystem_manager") {
      return false;
    }
    return true;
  }

  return false;
}

export async function checkIsEcosystemManager(user: any): Promise<boolean> {
  if (!user || !user.uid) return false;
  let adminDocData: Record<string, any> | null = null;
  if (db) {
    try {
      const adminDoc = await db.collection("admins").doc(user.uid).get();
      if (adminDoc.exists) {
        adminDocData = adminDoc.data() || {};
        if (
          adminDocData.isDisabled === true ||
          adminDocData.isSuspended === true ||
          String(adminDocData.status || "").trim().toLowerCase() === "suspended"
        ) {
          return false;
        }
      }
    } catch {
      // Fall through fail-closed
    }
  }
  if (user.ecosystemManager === true) return true;
  if (adminDocData && String(adminDocData.role || "").trim().toLowerCase() === "ecosystem_manager") {
    return true;
  }
  return false;
}

const requireAuth = async (req: express.Request, res: express.Response, next: express.NextFunction) => {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith("Bearer ")) {
    return res.status(401).json({ error: "Unauthorized: missing token" });
  }
  const token = authHeader.split("Bearer ")[1];
  try {
    const decodedToken = await verifyTokenSafely(token);
    (req as any).user = decodedToken;
    next();
  } catch (error) {
    console.error("Token err:", error); return res.status(401).json({ error: "Unauthorized: invalid or revoked token" });
  }
};

async function hydrateAdminActorOnRequest(req: express.Request, decodedToken: any): Promise<AdminActor> {
  let userDocData: Record<string, any> | null = null;
  let adminDocData: Record<string, any> | null = null;
  if (db && decodedToken?.uid) {
    try {
      const [userSnap, adminSnap] = await Promise.all([
        db.collection("users").doc(decodedToken.uid).get(),
        db.collection("admins").doc(decodedToken.uid).get(),
      ]);
      if (userSnap.exists) userDocData = userSnap.data() || null;
      if (adminSnap.exists) adminDocData = adminSnap.data() || null;
    } catch {
      // Non-blocking fallback to token claims
    }
  }
  const resolved = resolveAdminActorContext(decodedToken, userDocData, adminDocData);
  const isSuspendedActor = Boolean(
    adminDocData?.isDisabled === true ||
      adminDocData?.isSuspended === true ||
      String(adminDocData?.status || "").trim().toLowerCase() === "suspended" ||
      userDocData?.isDisabled === true ||
      userDocData?.isSuspended === true ||
      String(userDocData?.status || "").trim().toLowerCase() === "suspended"
  );
  const actor: AdminActor = {
    uid: decodedToken.uid,
    email: decodedToken.email || userDocData?.email || "",
    tier: resolved.tier,
    allowedPortals: resolved.allowedPortals,
    permissions: resolved.permissions,
    hasUnrestrictedPermissions: resolved.hasUnrestrictedPermissions,
    isSuperAdmin: resolved.isSuperAdmin,
    isEcosystemManagerOnly: resolved.isEcosystemManagerOnly,
    assignedLocation: resolved.assignedLocation,
  };
  (req as any).adminTier = resolved.tier;
  (req as any).adminActor = actor;
  (req as any).adminActorSuspended = isSuspendedActor;
  return actor;
}

const requireAdmin = async (req: express.Request, res: express.Response, next: express.NextFunction) => {
  let decodedToken = (req as any).user;
  if (!decodedToken) {
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith("Bearer ")) {
      return res.status(401).json({ error: "Unauthorized: missing token" });
    }
    const token = authHeader.split("Bearer ")[1];
    try {
      decodedToken = await verifyTokenSafely(token);
      (req as any).user = decodedToken;
    } catch (error) {
      console.error("Admin Token err:", error);
      return res.status(401).json({ error: "Unauthorized: invalid or revoked token" });
    }
  }

  try {
    const isAdmin = await checkIsAdmin(decodedToken);
    if (!isAdmin) {
      return res.status(403).json({ error: "Forbidden: requires admin privileges" });
    }

    const actor = await hydrateAdminActorOnRequest(req, decodedToken);
    if ((req as any).adminActorSuspended) {
      return res.status(403).json({ error: "Forbidden: administrator account is suspended" });
    }

    // Auto-migrate verified admin by applying compact claims (tier + allowedPortals) if missing or drifted
    const currentPortals = Array.isArray(decodedToken.allowedPortals)
      ? decodedToken.allowedPortals.join(",")
      : "";
    const desiredPortals = (actor.allowedPortals || []).join(",");
    if (
      decodedToken.admin !== true ||
      decodedToken.isAdmin !== true ||
      decodedToken.adminTier !== actor.tier ||
      currentPortals !== desiredPortals
    ) {
      try {
        const userRecord = await admin.auth().getUser(decodedToken.uid);
        const currentClaims = userRecord.customClaims || {};
        const compact = buildCompactAdminClaims({
          role: actor.isSuperAdmin ? "super_admin" : "admin",
          tier: actor.tier,
          allowedPortals: actor.allowedPortals || ["anytrader", "anyroller", "ecosystem"],
        });
        await admin.auth().setCustomUserClaims(decodedToken.uid, {
          ...currentClaims,
          ...compact,
        });
      } catch {
        // Non-blocking if identity toolkit is disabled
      }
    }

    next();
  } catch (error) {
    console.error("Admin check err:", error);
    return res.status(500).json({ error: "Internal server error during admin validation" });
  }
};

const requireEcosystemAccess = async (req: express.Request, res: express.Response, next: express.NextFunction) => {
  let decodedToken = (req as any).user;
  if (!decodedToken) {
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith("Bearer ")) {
      return res.status(401).json({ error: "Unauthorized: missing token" });
    }
    const token = authHeader.split("Bearer ")[1];
    try {
      decodedToken = await verifyTokenSafely(token);
      (req as any).user = decodedToken;
    } catch {
      return res.status(401).json({ error: "Unauthorized: invalid or revoked token" });
    }
  }

  try {
    const [isAdmin, isEco] = await Promise.all([
      checkIsAdmin(decodedToken),
      checkIsEcosystemManager(decodedToken),
    ]);
    if (!isAdmin && !isEco) {
      return res.status(403).json({ error: "Forbidden: requires ecosystem portal authorization" });
    }
    const actor = await hydrateAdminActorOnRequest(req, decodedToken);
    assertAdminScope(actor, {
      portal: "ecosystem",
      actionLabel: "accessing Ecosystem portal",
    });
    next();
  } catch (err: any) {
    sendHttpError(res, err, req);
  }
};

const requireAdminTier = (requiredTier: AdminCapabilityTier, actionLabel?: string) => {
  return (req: express.Request, res: express.Response, next: express.NextFunction) => {
    try {
      const actor: AdminActor = (req as any).adminActor || {
        uid: (req as any).user?.uid,
        email: (req as any).user?.email,
        tier: (req as any).adminTier || "support_readonly",
      };
      assertAdminCapability(actor, requiredTier, actionLabel);
      next();
    } catch (err: any) {
      sendHttpError(res, err, req);
    }
  };
};

const requireAdminScope = (requirement: AdminScopeRequirement) => {
  return (req: express.Request, res: express.Response, next: express.NextFunction) => {
    try {
      const actor: AdminActor = (req as any).adminActor || {
        uid: (req as any).user?.uid,
        email: (req as any).user?.email,
        tier: (req as any).adminTier || "support_readonly",
      };
      assertAdminScope(actor, requirement);
      next();
    } catch (err: any) {
      sendHttpError(res, err, req);
    }
  };
};

const timingSafeEqualStr = (a: string, b: string) => {
  try {
    const ab = Buffer.from(a);
    const bb = Buffer.from(b);
    return ab.length === bb.length && crypto.timingSafeEqual(ab, bb);
  } catch {
    return false;
  }
};

const requireCronOrAdmin = (req: express.Request, res: express.Response, next: express.NextFunction) => {
  const cronSecret = process.env.CRON_SECRET;
  if (!cronSecret && process.env.NODE_ENV === "production") {
    return res.status(500).json({ error: "Server misconfiguration: CRON_SECRET not set" });
  }

  const authHeader = req.headers.authorization;
  const providedSecret = (req.headers["x-cron-secret"] as string) || (authHeader?.startsWith("Bearer ") ? authHeader.slice(7) : undefined);

  if (cronSecret && providedSecret && timingSafeEqualStr(providedSecret, cronSecret)) {
    return next();
  }
  return requireAdmin(req, res, next);
};


let activeServerStartPromise: Promise<any> | null = null;

async function startServer() {
  if (activeServerStartPromise) {
    return activeServerStartPromise;
  }
  activeServerStartPromise = startServerInternal().catch((err) => {
    activeServerStartPromise = null;
    throw err;
  });
  return activeServerStartPromise;
}

async function startServerInternal() {
  const app = express();
  // Set trust proxy to 1 (trust single reverse proxy hop from Nginx / Cloud Run ingress)
  app.set("trust proxy", 1);
  const portArgIdx = process.argv.indexOf("--port");
  const cliPort = portArgIdx !== -1 ? Number(process.argv[portArgIdx + 1]) : NaN;
  const PORT = Number(process.env.PORT) || (Number.isFinite(cliPort) && cliPort > 0 ? cliPort : 3000);

  const isProd = process.env.NODE_ENV === "production";
  const isAiStudioContainer = Boolean(
    process.env.APPLET_ID ||
    (process.env.K_SERVICE && process.env.K_SERVICE.startsWith("ais-"))
  );

  // Allowed Origins Configuration for Web, PWA, and Preview
  const defaultAllowedOrigins: string[] = isProd
    ? []
    : [
        "http://localhost:3000",
        "http://localhost:5173",
        "https://localhost",
      ];
  const configuredAppOrigins = [process.env.APP_URL, process.env.PUBLIC_APP_URL]
    .map((candidate) => {
      if (!candidate) return null;
      try {
        const parsed = new URL(candidate.trim());
        return parsed.protocol === "https:" || !isProd ? parsed.origin : null;
      } catch {
        return null;
      }
    })
    .filter((origin): origin is string => Boolean(origin));
  const envAllowedOrigins = process.env.ALLOWED_ORIGINS
    ? process.env.ALLOWED_ORIGINS.split(",").map(o => o.trim()).filter(Boolean)
    : [];
  const allowedOriginsSet = new Set([
    ...defaultAllowedOrigins,
    ...configuredAppOrigins,
    ...envAllowedOrigins,
  ]);

  // Helper to validate origin strictly without substring hijacking vulnerabilities (e.g. evil-localhost.com)
  const isOriginAllowed = (origin: string, allowedSet: Set<string>): boolean => {
    if (allowedSet.has(origin)) {
      return true;
    }
    try {
      const parsed = new URL(origin);
      if (!isProd) {
        // Strict localhost check: hostname must be exactly localhost, 127.0.0.1, or ::1
        const isStrictLocalhost =
          parsed.hostname === "localhost" ||
          parsed.hostname === "127.0.0.1" ||
          parsed.hostname === "[::1]";
        if (isStrictLocalhost) {
          return true;
        }
      }
      // Preview container origins are permitted ONLY in non-production or AI Studio preview containers,
      // never in standalone production deployments (prevents multi-tenant *.run.app CORS exposure).
      if (
        (!isProd || isAiStudioContainer) &&
        parsed.protocol === "https:" &&
        (
          parsed.hostname.endsWith(".aistudio.google.com") ||
          parsed.hostname.endsWith(".ai.studio") ||
          (isAiStudioContainer && /^ais-(dev|pre)-[a-z0-9-]+\.run\.app$/i.test(parsed.hostname)) ||
          (!isProd && parsed.hostname.endsWith(".run.app"))
        )
      ) {
        return true;
      }
    } catch {
      return false;
    }
    return false;
  };

  // CORS middleware for Web and PWA clients
  app.use((req, res, next) => {
    const origin = req.headers.origin;
    if (origin) {
      const isAllowed = isOriginAllowed(origin, allowedOriginsSet);

      if (isAllowed) {
        res.setHeader("Access-Control-Allow-Origin", origin);
        res.setHeader("Access-Control-Allow-Credentials", "true");
        res.setHeader("Vary", "Origin");
      }
    }
    res.setHeader(
      "Access-Control-Allow-Methods",
      "GET, POST, PUT, PATCH, DELETE, OPTIONS, HEAD"
    );
    res.setHeader(
      "Access-Control-Allow-Headers",
      "Origin, X-Requested-With, Content-Type, Accept, Authorization, Cache-Control, Pragma, X-Firebase-AppCheck, stripe-signature"
    );
    
    if (req.method === "OPTIONS") {
      return res.status(204).end();
    }
    next();
  });

  // Production Security Headers: Comprehensive CSP, HSTS, Clickjacking Protection, MIME-sniffing defense, Referrer & Permissions Policies
  // Applied globally to all requests (pages, assets, and API endpoints)
  app.use((req, res, next) => {
    // 1. Strict-Transport-Security (HSTS): Enforce HTTPS connections for 1 year with subdomains and preload
    res.setHeader(
      "Strict-Transport-Security",
      "max-age=31536000; includeSubDomains; preload"
    );

    // 2. Comprehensive Content-Security-Policy (CSP)
    const aiStudioConnectOrigins = (!isProd || isAiStudioContainer)
      ? " https://ais-dev-vumupz44ljjitc6rsqobbz-437256678397.europe-west2.run.app https://ais-pre-vumupz44ljjitc6rsqobbz-437256678397.europe-west2.run.app"
      : "";
    const frameAncestorsDirective = (!isProd || isAiStudioContainer)
      ? "frame-ancestors 'self' https://ais-dev-vumupz44ljjitc6rsqobbz-437256678397.europe-west2.run.app https://ais-pre-vumupz44ljjitc6rsqobbz-437256678397.europe-west2.run.app https://*.run.app https://*.google.com https://*.google.co.uk https://ai.studio https://*.ai.studio https://studio.google.com https://*.googleusercontent.com https://*.usercontent.goog"
      : "frame-ancestors 'self'";

    const csp = [
      "default-src 'self'",
      "script-src 'self' 'unsafe-inline' https://apis.google.com https://*.googleapis.com https://*.gstatic.com https://js.stripe.com https://maps.googleapis.com https://*.firebaseapp.com",
      "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
      "font-src 'self' data: https://fonts.gstatic.com",
      "img-src 'self' data: blob: https:",
      "media-src 'self' data: blob: https:",
      `connect-src 'self' https://*.googleapis.com https://*.google.com https://*.firebaseio.com https://api.stripe.com https://*.cloudfunctions.net${aiStudioConnectOrigins} wss://*.firebaseio.com https://api.postcodes.io`,
      "frame-src 'self' https://js.stripe.com https://accounts.google.com https://*.firebaseapp.com https://*.google.com",
      frameAncestorsDirective,
      "worker-src 'self' blob:",
      "object-src 'none'",
      "base-uri 'self'",
    ].join('; ');

    res.setHeader("Content-Security-Policy", csp);

    // 3. Clickjacking Protection fallback for legacy clients in standalone production
    // Skip X-Frame-Options in development / AI Studio preview containers where embedded framing is governed by CSP frame-ancestors.
    if (isProd && !isAiStudioContainer) {
      res.setHeader("X-Frame-Options", "SAMEORIGIN");
    }

    // 4. MIME-type sniffing defense
    res.setHeader("X-Content-Type-Options", "nosniff");

    // 5. Referrer Policy
    res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");

    // 6. Permissions Policy
    res.setHeader(
      "Permissions-Policy",
      "geolocation=(self), microphone=(self), camera=(self)"
    );

    next();
  });

  // Normalizes client IP address, grouping IPv6 addresses into /64 prefix subnets to prevent rotation bypass
  function normalizeIpForRateLimiting(rawIp?: string): string {
    if (!rawIp) return "unknown-ip";
    const ip = rawIp.trim().replace(/^::ffff:/, ''); // strip IPv4-mapped IPv6 prefix
    if (ip.includes(':')) {
      // Group IPv6 addresses into /64 blocks (first 4 hextets)
      const parts = ip.split(':');
      return parts.slice(0, 4).join(':') + '::/64';
    }
    return ip;
  }

  // Rate limiters (UID first, grouped IPv6/IPv4 fallback)
  const limitKeyGenerator = (req: express.Request) => {
    return (req as any).user?.uid || normalizeIpForRateLimiting(req.ip || req.socket.remoteAddress);
  };

  // Distributed Firestore-backed rate limiters for multi-instance Cloud Run consistency (AT-ADMIN-OPS-06)
  const aiLimiter = rateLimit({
    windowMs: 1 * 60 * 1000,
    max: 50,
    keyGenerator: limitKeyGenerator,
    store: new FirestoreRateLimitStore({ prefix: "ai", windowMs: 60_000, getDb: () => db }),
    validate: false,
    message: { error: "Too many AI requests, please try again after a minute" },
  });
  
  const paymentLimiter = rateLimit({
    windowMs: 1 * 60 * 1000,
    max: 50,
    keyGenerator: limitKeyGenerator,
    store: new FirestoreRateLimitStore({ prefix: "payment", windowMs: 60_000, getDb: () => db }),
    validate: false,
    message: { error: "Too many payment requests, please try again after a minute" },
  });

  const paymentAttemptAbuseLimiter = AbuseDefenseEngine.createMiddleware("PAYMENT_ATTEMPT");

  const postcodeLimiter = rateLimit({
    windowMs: 1 * 60 * 1000,
    max: 30,
    keyGenerator: limitKeyGenerator,
    store: new FirestoreRateLimitStore({ prefix: "postcode", windowMs: 60_000, getDb: () => db }),
    validate: false,
    message: { error: "Too many postcode lookups, please try again after a minute" },
  });
  
  // QR handshake PINs are low entropy: constrain release attempts independently of the
  // high-capacity general API limiter. Persistent per-job lockout is an additional control.
  const handshakeLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 5,
    keyGenerator: limitKeyGenerator,
    store: new FirestoreRateLimitStore({ prefix: "handshake", windowMs: 15 * 60_000, getDb: () => db }),
    validate: false,
    message: { error: "Too many escrow release attempts. Please wait 15 minutes." },
  });

  const reviewLimiter = rateLimit({
    windowMs: 1 * 60 * 1000,
    max: 10,
    keyGenerator: limitKeyGenerator,
    store: new FirestoreRateLimitStore({ prefix: "review", windowMs: 60_000, getDb: () => db }),
    validate: false,
    message: { error: "Too many review submissions, please try again shortly" },
  });

  const tenantIssueLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 8,
    keyGenerator: limitKeyGenerator,
    store: new FirestoreRateLimitStore({ prefix: "tenant_issue", windowMs: 15 * 60_000, getDb: () => db }),
    validate: false,
    message: { error: "Too many repair reports submitted from this connection. Please wait 15 minutes." },
  });

  const generalLimiter = rateLimit({
    windowMs: 1 * 60 * 1000,
    max: 1000, // Bounded capacity for rapid navigation, polling, and iframe reloading
    keyGenerator: limitKeyGenerator,
    store: new FirestoreRateLimitStore({ prefix: "general", windowMs: 60_000, getDb: () => db }),
    validate: false,
    message: { error: "Too many requests, please try again after a minute" },
  });

  // Apply general limiter to all API routes
  app.use('/api/', generalLimiter);

  // Set anti-caching headers on all dynamic API endpoints
  app.use('/api/', (req, res, next) => {
    res.set({
      'Cache-Control': 'no-store, no-cache, must-revalidate, proxy-revalidate',
      'Pragma': 'no-cache',
      'Expires': '0',
      'Surrogate-Control': 'no-store'
    });
    next();
  });

  // Meta WhatsApp Cloud API Webhook Verification & Inbound Handler (MUST come before express.json() for raw HMAC-SHA256 verification)
  app.get("/api/webhooks/whatsapp", (req, res) => {
    const cfg = getMetaWhatsAppConfig();
    const mode = String(req.query["hub.mode"] || "");
    const token = String(req.query["hub.verify_token"] || "");
    const challenge = String(req.query["hub.challenge"] || "");

    if (!cfg.verifyToken) {
      return res.status(503).send("WhatsApp webhook verification token not configured.");
    }
    const providedBuf = Buffer.from(token, "utf8");
    const expectedBuf = Buffer.from(cfg.verifyToken, "utf8");
    const tokenMatches =
      providedBuf.length === expectedBuf.length &&
      crypto.timingSafeEqual(providedBuf, expectedBuf);

    if (mode === "subscribe" && tokenMatches && challenge) {
      return res.status(200).type("text/plain").send(challenge);
    }
    return res.status(403).send("Forbidden");
  });

  app.post("/api/webhooks/whatsapp", express.raw({ type: "application/json" }), async (req, res) => {
    try {
      const cfg = getMetaWhatsAppConfig();
      if (!cfg.appSecret) {
        return res.status(503).json({ error: "Meta WhatsApp webhook secret is not configured." });
      }
      const rawBody = Buffer.isBuffer(req.body)
        ? req.body
        : Buffer.from(typeof req.body === "string" ? req.body : JSON.stringify(req.body || ""), "utf8");
      const signature = req.headers["x-hub-signature-256"] as string | undefined;

      if (!verifyMetaWebhookSignature(rawBody, signature, cfg.appSecret)) {
        return res.status(401).json({ error: "Invalid webhook signature." });
      }

      let parsed: any = {};
      try {
        parsed = JSON.parse(rawBody.toString("utf8"));
      } catch {
        return res.status(400).json({ error: "Malformed JSON payload." });
      }

      const outcome = await handleMetaWhatsAppWebhook(db, parsed, { config: cfg });
      return res.status(200).json({ received: true, ...outcome });
    } catch (error: any) {
      console.error("Meta WhatsApp webhook error:", error);
      return res.status(500).json({ error: "Webhook processing failed." });
    }
  });

  // Stripe Webhook MUST come before express.json()
  app.post('/api/webhook', express.raw({ type: 'application/json' }), async (req, res) => {
    let event: Stripe.Event | undefined;
    let claimToken: string | null = null;
    let assignedWorkerId: string | undefined;
    try {
      let stripeClient;
      try {
        stripeClient = getStripe();
      } catch (e) {
        // Return 503 so Stripe retries once Stripe configuration is restored (never 200 which drops live payments!)
        console.error("Stripe webhook received while Stripe is not configured; returning 503 for retry.");
        return res.status(503).send("Stripe payment processor unavailable");
      }

      const sig = req.headers['stripe-signature'];
      const webhookSecret = process.env.STRIPE_WEBHOOK_SECRET;

      if (!webhookSecret || !sig) {
        console.error("Stripe Webhook rejected: missing STRIPE_WEBHOOK_SECRET or stripe-signature header");
        return res.status(400).send("Webhook Error: Missing signature or webhook secret");
      }

      try {
        event = stripeClient.webhooks.constructEvent(req.body, sig, webhookSecret);
      } catch (err: any) {
        console.error(`Webhook signature verification failed: ${err.message}`);
        return res.status(400).send(`Webhook Error: ${err.message}`);
      }

      // Handle the event
      if (!db) {
        console.error("[Stripe Webhook] Database unavailable; returning 503 so Stripe retries.");
        return res.status(503).json({ error: "Database service temporarily unavailable" });
      }

      // Idempotency: Use a transaction to atomically claim 'processing' state with stale-worker lease takeover
      const eventRef = db.collection("processed_stripe_events").doc(event.id);
      assignedWorkerId = `worker_${Math.random().toString(36).substring(7)}`;
      claimToken = crypto.randomUUID();
      try {
        const claimResult = await claimStripeEventLease(db, event.id, {
          workerId: assignedWorkerId,
          claimToken,
        });

        if (!claimResult.claimed) {
           return res.status(200).send("Already processed or currently processing");
        }
      } catch (txErr) {
        console.error("Webhook idempotency transaction error:", txErr);
        return res.status(500).send("Internal Error");
      }

      if (event.type === 'checkout.session.completed') {
        const session = event.data.object as Stripe.Checkout.Session;
        if (session.mode === 'setup') {
          let syncResult = { updated: false, defaultPaymentMethodId: null as string | null };
          try {
            syncResult = await syncDefaultPaymentMethodFromSetupSession({ stripe: stripeClient, session });
          } catch (setupSyncErr) {
            console.warn(`[Webhook Warning] Failed to sync default payment method for setup session ${session.id}:`, setupSyncErr);
          }
          await db.runTransaction(async (tx: any) => {
            const claimSnap = await tx.get(eventRef);
            const claimData = claimSnap.data() || {};
            if (!ownsStripeWebhookClaim(claimData, claimToken)) {
              throw new Error('Webhook claim lost before setup-session completion.');
            }
            tx.update(eventRef, {
              status: 'completed',
              setupDefaultSynced: syncResult.updated,
              defaultPaymentMethodId: syncResult.defaultPaymentMethodId,
              claimToken: admin.firestore.FieldValue.delete()
            });
          });
          return res.status(200).json({ received: true, status: 'setup_completed', defaultUpdated: syncResult.updated });
        }
        if (session.payment_status !== 'paid') {
          console.warn(`[Webhook Warning] Checkout session ${session.id} completed with payment_status '${session.payment_status}'. Skipping fulfillment until paid.`);
          await db.runTransaction(async (tx: any) => {
              const claimSnap = await tx.get(eventRef);
              const claimData = claimSnap.data() || {};
              if (!ownsStripeWebhookClaim(claimData, claimToken)) {
                throw new Error('Webhook claim lost before checkout fulfillment mutation.');
              }
            const latest = await tx.get(eventRef);
            if (latest.data()?.claimToken !== claimToken || latest.data()?.status !== 'processing') throw new Error('Webhook claim lost before unpaid-event completion.');
            tx.update(eventRef, { status: 'completed', skippedReason: 'payment_not_paid', claimToken: admin.firestore.FieldValue.delete() });
          });
          return res.status(200).json({ received: true, status: 'skipped_unpaid' });
        }

        // Sprint 3: Direct-to-Trader Private Site Visit Invoice Stripe Connect Pay Link Fulfillment
        if (db && session.metadata?.type === "site_visit_invoice_payment" && session.metadata?.invoiceId) {
          const svInvoiceId = String(session.metadata.invoiceId).trim();
          const svBusinessId = String(session.metadata.businessId || "").trim();
          const svSnap = await db.collection("invoices").doc(svInvoiceId).get();
          const svData = svSnap.exists ? svSnap.data() || {} : null;
          if (
            !svData ||
            svData.source !== "site_visit" ||
            (svBusinessId && svData.businessId !== svBusinessId && svData.traderId !== svBusinessId)
          ) {
            throw new Error("Site Visit invoice payment fulfillment rejected: authoritative invoice binding mismatch.");
          }
          const amountPaidPence = Number(session.amount_total || session.metadata.amountPence || 0);
          await fulfillSiteVisitInvoicePaymentCommand({
            db,
            invoiceId: svInvoiceId,
            sessionId: session.id,
            amountPaidPence,
            paymentIntentId: typeof session.payment_intent === "string" ? session.payment_intent : "",
            eventId: event.id,
          });
          await db.runTransaction(async (tx: any) => {
            const claimSnap = await tx.get(eventRef);
            const claimData = claimSnap.data() || {};
            if (!ownsStripeWebhookClaim(claimData, claimToken)) {
              throw new Error("Webhook claim lost before Site Visit invoice payment completion.");
            }
            tx.update(eventRef, {
              status: "completed",
              siteVisitInvoiceId: svInvoiceId,
              claimToken: admin.firestore.FieldValue.delete(),
            });
          });
          return res.status(200).json({ received: true, status: "site_visit_invoice_paid" });
        }

        // Supply Network Phase 2: Real Stripe Checkout BOM Escrow Funding & Upgrade Delta Fulfillment
        if (db && session.metadata?.type === "bom_order_payment" && session.metadata?.orderId) {
          const bomOrderId = String(session.metadata.orderId).trim();
          const paymentKind =
            session.metadata.paymentKind === "upgrade_delta" ? "upgrade_delta" : "order_full";
          const amountPaidPence = Number(session.amount_total || session.metadata.amountPence || 0);
          await fulfillBomOrderPaymentCommand({
            db,
            orderId: bomOrderId,
            sessionId: session.id,
            amountPaidPence,
            paymentIntentId: typeof session.payment_intent === "string" ? session.payment_intent : "",
            eventId: event.id,
            paymentKind,
            payerUid: session.metadata.payerUid || undefined,
            payerRole: session.metadata.payerRole || undefined,
            vatInvoiceRecipientName: session.metadata.vatInvoiceRecipientName || undefined,
          });
          await db.runTransaction(async (tx: any) => {
            const claimSnap = await tx.get(eventRef);
            const claimData = claimSnap.data() || {};
            if (!ownsStripeWebhookClaim(claimData, claimToken)) {
              throw new Error("Webhook claim lost before BOM order payment completion.");
            }
            tx.update(eventRef, {
              status: "completed",
              bomOrderId,
              bomPaymentKind: paymentKind,
              claimToken: admin.firestore.FieldValue.delete(),
            });
          });
          return res.status(200).json({ received: true, status: "bom_order_paid" });
        }

        // Checkout fulfillment must be backed by the exact server-created intent.
        // Never fall back to Stripe session metadata when the authoritative record is absent.
        if (!db || !session.metadata?.intentId || !session.client_reference_id) {
          throw new Error("Checkout fulfillment rejected: authoritative intent or database binding is missing.");
        }
        const intentRef = db.collection("payment_intents").doc(session.metadata.intentId);
        const intentDoc = await intentRef.get();
        if (!intentDoc.exists) {
          throw new Error("Checkout fulfillment rejected: payment intent record was not found.");
        }
        const intent = intentDoc.data() || {};
        const bindingState = evaluateCheckoutIntentBinding(intent, session as any);
        if (bindingState === "pending") {
          // Stripe can deliver checkout.session.completed before the checkout route
          // persists the returned Session ID on the intent. Keep this retryable.
          throw new Error("Checkout intent binding is still being finalized; retry webhook processing.");
        }
        if (bindingState === "mismatch") {
          await db.runTransaction(async (tx: any) => {
            const [claimSnap, latestIntent] = await Promise.all([tx.get(eventRef), tx.get(intentRef)]);
            const claimData = claimSnap.data() || {};
            if (!ownsStripeWebhookClaim(claimData, claimToken)) {
              throw new Error('Webhook claim lost before checkout intent review mutation.');
            }
            if (latestIntent.exists) tx.update(intentRef, {
              status: "review_required",
              reviewReason: "checkout_session_intent_binding_mismatch",
              reviewSessionId: session.id,
              reviewAt: admin.firestore.FieldValue.serverTimestamp()
            });
          });
          throw new Error("Checkout fulfillment rejected: Stripe session does not match its authoritative payment intent.");
        }
        await db.runTransaction(async (tx: any) => {
          const [claimSnap, latestIntent] = await Promise.all([tx.get(eventRef), tx.get(intentRef)]);
          const claimData = claimSnap.data() || {};
          if (!ownsStripeWebhookClaim(claimData, claimToken)) {
            throw new Error('Webhook claim lost before checkout intent processing mutation.');
          }
          if (!latestIntent.exists) throw new Error('Checkout intent disappeared before processing.');
          tx.update(intentRef, {
            status: "processing",
            processingStartedAt: admin.firestore.FieldValue.serverTimestamp()
          });
        });
        const userId = intent.userId;
        const meta = intent.metadata || {};
          
          if ((meta?.isVideoPro === 'true' || meta?.type === 'video_pro_subscription') && userId && db) {
            if (session.mode !== "subscription" || typeof session.subscription !== "string" || !session.subscription) {
              throw new Error("Subscription fulfilment requires a valid Stripe Subscription ID.");
            }
            const subscriptionId = session.subscription;
            const periodEndIso = await resolveSubscriptionPeriodEndIso(stripeClient, subscriptionId);
            const userRef = db.collection("users").doc(userId);
            const markerRef = db.collection("stripe_fulfillments").doc(`video_pro_${session.id}`);
            await db.runTransaction(async (tx: any) => {
              const claimSnap = await tx.get(eventRef);
              const claimData = claimSnap.data() || {};
              if (!ownsStripeWebhookClaim(claimData, claimToken)) {
                throw new Error('Webhook claim lost before checkout fulfillment mutation.');
              }
              const [userSnap, markerSnap] = await Promise.all([tx.get(userRef), tx.get(markerRef)]);
              if (!userSnap.exists) throw new Error("Video Pro subscription user does not exist.");
              if (markerSnap.exists) return;
              const current = userSnap.data() || {};
              if (!canReplaceLinkedSubscription({
                existingSubscriptionId: current.videoProSubscriptionId,
                incomingSubscriptionId: subscriptionId,
                existingStatus: current.videoProSubscriptionStatus,
                isCurrentlyActive: current.hasVerifiedVideoProSubscription,
              })) {
                throw new Error("A different active Video Pro subscription is already linked; manual reconciliation required.");
              }
              // Video verification credential is strictly moderated by admin; subscription purchase must never bypass review.
              tx.update(userRef, {
                hasVerifiedVideoProSubscription: true,
                videoProSubscriptionStatus: "active",
                videoProCancelAtPeriodEnd: false,
                videoProSubscribedAt: current.videoProSubscribedAt || new Date().toISOString(),
                videoProSubscriptionId: subscriptionId,
                ...(periodEndIso ? { videoProCurrentPeriodEnd: periodEndIso } : {}),
                updatedAt: admin.firestore.FieldValue.serverTimestamp()
              });
              tx.create(markerRef, { eventId: event.id, sessionId: session.id, subscriptionId, userId, type: "video_pro_subscription", createdAt: admin.firestore.FieldValue.serverTimestamp() });
            });
            try {
              const pubRef = db.collection("public_profiles").doc(userId);
              const pubSnap = await pubRef.get();
              if (pubSnap.exists) {
                await pubRef.update({
                  hasVerifiedVideoProSubscription: true,
                  updatedAt: admin.firestore.FieldValue.serverTimestamp(),
                });
              }
            } catch { /* non-fatal public profile sync */ }
          }
          else if ((meta?.isExclusiveAddon === 'true' || meta?.type === 'exclusive_leads') && userId && db) {
            if (session.mode !== "subscription" || typeof session.subscription !== "string" || !session.subscription) {
              throw new Error("Subscription fulfilment requires a valid Stripe Subscription ID.");
            }
            const subscriptionId = session.subscription;
            const periodEndIso = await resolveSubscriptionPeriodEndIso(stripeClient, subscriptionId);
            const userRef = db.collection("users").doc(userId);
            const markerRef = db.collection("stripe_fulfillments").doc(`exclusive_leads_${session.id}`);
            await db.runTransaction(async (tx: any) => {
              const claimSnap = await tx.get(eventRef);
              const claimData = claimSnap.data() || {};
              if (!ownsStripeWebhookClaim(claimData, claimToken)) {
                throw new Error('Webhook claim lost before checkout fulfillment mutation.');
              }
              const [userSnap, markerSnap] = await Promise.all([tx.get(userRef), tx.get(markerRef)]);
              if (!userSnap.exists) throw new Error("Exclusive Leads subscription user does not exist.");
              if (markerSnap.exists) return;
              const current = userSnap.data() || {};
              if (!canReplaceLinkedSubscription({
                existingSubscriptionId: current.exclusiveSubscriptionId,
                incomingSubscriptionId: subscriptionId,
                existingStatus: current.exclusiveSubscriptionStatus,
                isCurrentlyActive: current.hasExclusiveAddon,
              })) {
                throw new Error("A different Exclusive Leads subscription is already linked; manual reconciliation required.");
              }
              tx.update(userRef, {
                hasExclusiveAddon: true,
                isExclusiveActive: true,
                exclusiveSubscriptionStatus: "active",
                exclusiveCancelAtPeriodEnd: false,
                exclusiveSubscribedAt: current.exclusiveSubscribedAt || new Date().toISOString(),
                exclusiveSubscriptionId: subscriptionId,
                ...(periodEndIso ? { exclusiveCurrentPeriodEnd: periodEndIso } : {}),
                updatedAt: admin.firestore.FieldValue.serverTimestamp()
              });
              tx.create(markerRef, { eventId: event.id, sessionId: session.id, subscriptionId, userId, type: "exclusive_leads", createdAt: admin.firestore.FieldValue.serverTimestamp() });
            });
          }
          else if ((meta?.type === "appointments" || meta?.subscriptionType === "appointments") && userId && db) {
            if (session.mode !== "subscription" || typeof session.subscription !== "string" || !session.subscription) {
              throw new Error("Appointments add-on fulfilment requires a valid Stripe Subscription ID.");
            }
            const subscriptionId = session.subscription;
            const periodEndIso = await resolveSubscriptionPeriodEndIso(stripeClient, subscriptionId);
            const userRef = db.collection("users").doc(userId);
            const pubRef = db.collection("public_profiles").doc(userId);
            const markerRef = db.collection("stripe_fulfillments").doc(`appointments_${session.id}`);
            await db.runTransaction(async (tx: any) => {
              const claimSnap = await tx.get(eventRef);
              const claimData = claimSnap.data() || {};
              if (!ownsStripeWebhookClaim(claimData, claimToken)) {
                throw new Error('Webhook claim lost before checkout fulfillment mutation.');
              }
              const [userSnap, markerSnap, pubSnap] = await Promise.all([tx.get(userRef), tx.get(markerRef), tx.get(pubRef)]);
              if (!userSnap.exists) throw new Error("Appointments subscription user does not exist.");
              if (markerSnap.exists) return;
              const current = userSnap.data() || {};
              if (!canReplaceLinkedSubscription({
                existingSubscriptionId: current.appointmentsSubscriptionId,
                incomingSubscriptionId: subscriptionId,
                existingStatus: current.appointmentsSubscriptionStatus,
                isCurrentlyActive: current.hasAppointmentsAddon,
              })) {
                throw new Error("A different Appointments subscription is already linked; manual reconciliation required.");
              }
              const nextApptSettings = {
                ...(current.appointmentSettings || {}),
                enabled: true,
              };
              tx.update(userRef, {
                hasAppointmentsAddon: true,
                appointmentsSubscriptionId: subscriptionId,
                appointmentsSubscriptionStatus: "active",
                appointmentsCancelAtPeriodEnd: false,
                appointmentsSubscribedAt: current.appointmentsSubscribedAt || new Date().toISOString(),
                ...(periodEndIso ? { appointmentsCurrentPeriodEnd: periodEndIso } : {}),
                appointmentSettings: nextApptSettings,
                updatedAt: admin.firestore.FieldValue.serverTimestamp()
              });
              if (pubSnap.exists) {
                tx.update(pubRef, {
                  appointmentSettings: nextApptSettings,
                  updatedAt: admin.firestore.FieldValue.serverTimestamp(),
                });
              }
              tx.create(markerRef, { eventId: event.id, sessionId: session.id, subscriptionId, userId, type: "appointments", createdAt: admin.firestore.FieldValue.serverTimestamp() });
            });
          }
          else if ((meta?.type === "site_visit_subscription" || meta?.subscriptionType === "site_visit") && userId && db) {
            if (session.mode !== "subscription" || typeof session.subscription !== "string" || !session.subscription) {
              throw new Error("Site Visit to Invoice fulfilment requires a valid Stripe Subscription ID.");
            }
            const subscriptionId = session.subscription;
            const resolvedPlanKey = resolveSiteVisitPlanKeyFromPriceId(meta?.siteVisitPlan) || "solo";
            const planSpec = SITE_VISIT_PLAN_SPECS[resolvedPlanKey];
            const appliedDiscountPct = Math.max(0, Math.min(100, Number(meta?.appliedDiscountPct || 0)));
            const periodEndIso = await resolveSubscriptionPeriodEndIso(stripeClient, subscriptionId);
            const userRef = db.collection("users").doc(userId);
            const markerRef = db.collection("stripe_fulfillments").doc(`site_visit_${session.id}`);
            await db.runTransaction(async (tx: any) => {
              const claimSnap = await tx.get(eventRef);
              const claimData = claimSnap.data() || {};
              if (!ownsStripeWebhookClaim(claimData, claimToken)) {
                throw new Error('Webhook claim lost before checkout fulfillment mutation.');
              }
              const [userSnap, markerSnap] = await Promise.all([tx.get(userRef), tx.get(markerRef)]);
              if (!userSnap.exists) throw new Error("Site Visit subscription user does not exist.");
              if (markerSnap.exists) return;
              const current = userSnap.data() || {};
              if (
                current.siteVisitSubscriptionId &&
                current.siteVisitSubscriptionId !== subscriptionId &&
                !canReplaceLinkedSubscription({
                  existingSubscriptionId: current.siteVisitSubscriptionId,
                  incomingSubscriptionId: subscriptionId,
                  existingStatus: current.siteVisitStatus,
                  isCurrentlyActive: current.hasSiteVisitAddon && current.siteVisitPlan === resolvedPlanKey,
                })
              ) {
                throw new Error("A different Site Visit subscription is already linked; manual reconciliation required.");
              }
              const companySettings = normalizeSiteVisitCompanySettings(current.siteVisitCompanySettings, current);
              const isTransitionFromTrialOrInactive = current.siteVisitPlan === "trial" || current.siteVisitPlan === "none" || !current.siteVisitPlan;
              tx.update(userRef, {
                hasSiteVisitAddon: true,
                siteVisitPlan: resolvedPlanKey,
                siteVisitStatus: "active",
                siteVisitIncludedViaPlatinum: false,
                siteVisitSubscriptionId: subscriptionId,
                siteVisitCancelAtPeriodEnd: false,
                siteVisitAppliedDiscountPct: appliedDiscountPct,
                siteVisitInvoiceLimit: planSpec.monthlyInvoiceLimit,
                siteVisitSeatLimit: planSpec.seatLimit,
                ...(isTransitionFromTrialOrInactive ? { siteVisitInvoicesCreatedThisPeriod: 0 } : {}),
                siteVisitSubscribedAt: current.siteVisitSubscribedAt || new Date().toISOString(),
                ...(periodEndIso ? { siteVisitCurrentPeriodEnd: periodEndIso } : {}),
                siteVisitCompanySettings: companySettings,
                updatedAt: admin.firestore.FieldValue.serverTimestamp(),
              });
              tx.create(markerRef, {
                eventId: event.id,
                sessionId: session.id,
                subscriptionId,
                userId,
                plan: resolvedPlanKey,
                type: "site_visit_subscription",
                createdAt: admin.firestore.FieldValue.serverTimestamp(),
              });
            });
          }
          else if ((meta?.type === "bookkeeping_subscription" || meta?.subscriptionType === "bookkeeping") && userId && db) {
            if (session.mode !== "subscription" || typeof session.subscription !== "string" || !session.subscription) {
              throw new Error("Bookkeeping add-on fulfilment requires a valid Stripe Subscription ID.");
            }
            const subscriptionId = session.subscription;
            const periodEndIso = await resolveSubscriptionPeriodEndIso(stripeClient, subscriptionId);
            const userRef = db.collection("users").doc(userId);
            const markerRef = db.collection("stripe_fulfillments").doc(`bookkeeping_${session.id}`);
            await db.runTransaction(async (tx: any) => {
              const claimSnap = await tx.get(eventRef);
              const claimData = claimSnap.data() || {};
              if (!ownsStripeWebhookClaim(claimData, claimToken)) {
                throw new Error('Webhook claim lost before checkout fulfillment mutation.');
              }
              const [userSnap, markerSnap] = await Promise.all([tx.get(userRef), tx.get(markerRef)]);
              if (!userSnap.exists) throw new Error("Bookkeeping add-on user does not exist.");
              if (markerSnap.exists) return;
              const current = userSnap.data() || {};
              if (
                current.bookkeepingStripeSubscriptionId &&
                current.bookkeepingStripeSubscriptionId !== subscriptionId &&
                !canReplaceLinkedSubscription({
                  existingSubscriptionId: current.bookkeepingStripeSubscriptionId,
                  incomingSubscriptionId: subscriptionId,
                  existingStatus: current.bookkeepingSubscriptionStatus,
                  isCurrentlyActive: Boolean(current.hasBookkeepingAddon),
                })
              ) {
                throw new Error("A different Bookkeeping subscription is already linked; manual reconciliation required.");
              }
              tx.update(userRef, {
                hasBookkeepingAddon: true,
                bookkeepingSubscriptionStatus: "active",
                bookkeepingStripeSubscriptionId: subscriptionId,
                bookkeepingCancelAtPeriodEnd: false,
                bookkeepingPricePence: Number(session.amount_total || 999),
                bookkeepingSubscribedAt: current.bookkeepingSubscribedAt || new Date().toISOString(),
                ...(periodEndIso ? { bookkeepingCurrentPeriodEnd: periodEndIso } : {}),
                updatedAt: admin.firestore.FieldValue.serverTimestamp(),
              });
              tx.create(markerRef, {
                eventId: event.id,
                sessionId: session.id,
                subscriptionId,
                userId,
                type: "bookkeeping_subscription",
                createdAt: admin.firestore.FieldValue.serverTimestamp(),
              });
            });
          }
          else if (meta?.type === "driver_bookkeeping" || meta?.subscriptionType === "driver_bookkeeping") {
            if (session.mode !== "subscription" || typeof session.subscription !== "string" || !session.subscription) {
              throw new Error("Driver Bookkeeping fulfilment requires a valid Stripe Subscription ID.");
            }
            const subscriptionId = session.subscription;
            const periodEndIso = await resolveSubscriptionPeriodEndIso(stripeClient, subscriptionId);
            const userRef = db.collection("users").doc(userId);
            const markerRef = db.collection("stripe_fulfillments").doc(`driver_bookkeeping_${session.id}`);
            await db.runTransaction(async (tx: any) => {
              const claimSnap = await tx.get(eventRef);
              const claimData = claimSnap.data() || {};
              if (!ownsStripeWebhookClaim(claimData, claimToken)) {
                throw new Error('Webhook claim lost before checkout fulfillment mutation.');
              }
              const [userSnap, markerSnap] = await Promise.all([tx.get(userRef), tx.get(markerRef)]);
              if (!userSnap.exists) throw new Error("Driver Bookkeeping subscription user does not exist.");
              if (markerSnap.exists) return;
              const current = userSnap.data() || {};
              if (!canReplaceLinkedSubscription({
                existingSubscriptionId: current.driverBookkeepingSubscriptionId,
                incomingSubscriptionId: subscriptionId,
                existingStatus: current.driverBookkeepingSubscriptionStatus,
                isCurrentlyActive: current.hasDriverBookkeepingAddon,
              })) {
                throw new Error("A different active Driver Bookkeeping subscription is already linked; manual reconciliation required.");
              }
              tx.update(userRef, {
                hasDriverBookkeepingAddon: true,
                driverBookkeepingSubscriptionId: subscriptionId,
                driverBookkeepingSubscriptionStatus: "active",
                driverBookkeepingCancelAtPeriodEnd: false,
                driverBookkeepingSubscribedAt: current.driverBookkeepingSubscribedAt || new Date().toISOString(),
                ...(periodEndIso ? { driverBookkeepingCurrentPeriodEnd: periodEndIso } : {}),
                updatedAt: admin.firestore.FieldValue.serverTimestamp(),
              });
              tx.create(markerRef, {
                eventId: event.id,
                sessionId: session.id,
                subscriptionId,
                userId,
                type: "driver_bookkeeping",
                createdAt: admin.firestore.FieldValue.serverTimestamp(),
              });
            });
          }
          else if (meta?.type === "driver_gold" || meta?.subscriptionType === "driver_gold") {
            if (session.mode !== "subscription" || typeof session.subscription !== "string" || !session.subscription) {
              throw new Error("Gold Driver fulfilment requires a valid Stripe Subscription ID.");
            }
            const subscriptionId = session.subscription;
            const [periodEndIso, liveRidesCfg] = await Promise.all([
              resolveSubscriptionPeriodEndIso(stripeClient, subscriptionId),
              loadRidesFareConfig(db).catch(() => DEFAULT_RIDES_FARE_CONFIG),
            ]);
            const userRef = db.collection("users").doc(userId);
            const markerRef = db.collection("stripe_fulfillments").doc(`driver_gold_${session.id}`);
            await db.runTransaction(async (tx: any) => {
              const claimSnap = await tx.get(eventRef);
              const claimData = claimSnap.data() || {};
              if (!ownsStripeWebhookClaim(claimData, claimToken)) {
                throw new Error('Webhook claim lost before checkout fulfillment mutation.');
              }
              const [userSnap, markerSnap] = await Promise.all([tx.get(userRef), tx.get(markerRef)]);
              if (!userSnap.exists) throw new Error("Gold Driver subscription user does not exist.");
              if (markerSnap.exists) return;
              const current = userSnap.data() || {};
              if (!canReplaceLinkedSubscription({
                existingSubscriptionId: current.driverSubscriptionId,
                incomingSubscriptionId: subscriptionId,
                existingStatus: current.driverSubscriptionStatus,
                isCurrentlyActive: current.isGoldDriver,
              })) {
                throw new Error("A different active Gold Driver subscription is already linked; manual reconciliation required.");
              }
              tx.update(userRef, {
                isGoldDriver: true,
                driverTier: "gold",
                driverSubscriptionId: subscriptionId,
                driverSubscriptionStatus: "active",
                commissionRate: liveRidesCfg.goldCommissionRate,
                destinationFilters: 4,
                advanceBookingDays: 14,
                priorityDispatch: 50,
                driverCancelAtPeriodEnd: false,
                driverSubscribedAt: current.driverSubscribedAt || new Date().toISOString(),
                ...(periodEndIso ? { driverCurrentPeriodEnd: periodEndIso } : {}),
                updatedAt: admin.firestore.FieldValue.serverTimestamp()
              });
              tx.create(markerRef, { eventId: event.id, sessionId: session.id, subscriptionId, userId, type: "driver_gold", createdAt: admin.firestore.FieldValue.serverTimestamp() });
            });
          }
          else if (meta?.type === "gotham_saas" || meta?.subscriptionType === "gotham_saas") {
            if (session.mode !== "subscription" || typeof session.subscription !== "string" || !session.subscription) {
              throw new Error("Gotham SaaS fulfilment requires a valid Stripe Subscription ID.");
            }
            const subscriptionId = session.subscription;
            const periodEndIso = await resolveSubscriptionPeriodEndIso(stripeClient, subscriptionId);
            const doorsCount = Math.max(1, Math.min(100000, Math.floor(Number(meta.gothamDoorsCount) || 100)));
            const billingCycle = meta.gothamBillingCycle === "annual" ? "annual" : "monthly";
            const gothamTierName = String(meta.gothamTierName || meta.tierName || "Starter Housing Authority");
            const userRef = db.collection("users").doc(userId);
            const markerRef = db.collection("stripe_fulfillments").doc(`gotham_saas_${session.id}`);
            await db.runTransaction(async (tx: any) => {
              const claimSnap = await tx.get(eventRef);
              const claimData = claimSnap.data() || {};
              if (!ownsStripeWebhookClaim(claimData, claimToken)) {
                throw new Error('Webhook claim lost before checkout fulfillment mutation.');
              }
              const [userSnap, markerSnap] = await Promise.all([tx.get(userRef), tx.get(markerRef)]);
              if (!userSnap.exists) throw new Error("Gotham SaaS subscription user does not exist.");
              if (markerSnap.exists) return;
              const current = userSnap.data() || {};
              if (!canReplaceLinkedSubscription({
                existingSubscriptionId: current.gothamSubscriptionId,
                incomingSubscriptionId: subscriptionId,
                existingStatus: current.gothamSubscriptionStatus,
                isCurrentlyActive: current.isGothamSubscriber,
              })) {
                throw new Error("A different active Gotham SaaS subscription is already linked; manual reconciliation required.");
              }
              tx.update(userRef, {
                isGothamSubscriber: true,
                subscriptionType: "gotham_saas",
                tier: "gotham",
                tierId: gothamTierName,
                gothamSubscriptionId: subscriptionId,
                gothamSubscriptionStatus: "active",
                gothamDoorsCount: doorsCount,
                gothamTierName,
                gothamBillingCycle: billingCycle,
                gothamCancelAtPeriodEnd: false,
                gothamSubscribedAt: current.gothamSubscribedAt || new Date().toISOString(),
                ...(periodEndIso ? { gothamCurrentPeriodEnd: periodEndIso } : {}),
                updatedAt: admin.firestore.FieldValue.serverTimestamp()
              });
              tx.create(markerRef, { eventId: event.id, sessionId: session.id, subscriptionId, userId, type: "gotham_saas", doorsCount, tierName: gothamTierName, billingCycle, createdAt: admin.firestore.FieldValue.serverTimestamp() });
            });
          }
          else if (session.mode === 'subscription') {
            const subscriptionId = typeof session.subscription === "string" ? session.subscription : "";
            if (!userId || !db || !subscriptionId) throw new Error("Membership subscription fulfillment is missing user or Stripe subscription ID.");
            const rawTier = meta?.tierName || "Pro";
            const lowerTier = String(rawTier).toLowerCase();
            let canonicalTier = 'pro';
            let isLandlord = false;
            if (lowerTier.includes('landlord') || meta?.tier === 'landlord' || meta?.subscriptionType === 'landlord') {
              canonicalTier = 'landlord'; isLandlord = true;
            } else if (lowerTier.includes('platinum') || lowerTier.includes('enterprise powerhouse')) canonicalTier = 'platinum';
            else if (lowerTier.includes('gold') || lowerTier.includes('elite') || lowerTier.includes('premium') || lowerTier.includes('business professional')) canonicalTier = 'premium';
            else if (lowerTier.includes('silver') || lowerTier.includes('pro') || lowerTier.includes('professional')) canonicalTier = 'pro';
            else canonicalTier = 'payg';
            const userRef = db.collection("users").doc(userId);
            const markerRef = db.collection("stripe_fulfillments").doc(`membership_${session.id}`);
            const landlordPatch = isLandlord
              ? buildLandlordCheckoutFulfillmentPatch(
                  subscriptionId,
                  await stripeClient.subscriptions.retrieve(subscriptionId) as any
                )
              : null;
            const membershipPeriodEndIso = !isLandlord
              ? await resolveSubscriptionPeriodEndIso(stripeClient, subscriptionId)
              : undefined;
            await db.runTransaction(async (tx: any) => {
              const claimSnap = await tx.get(eventRef);
              const claimData = claimSnap.data() || {};
              if (!ownsStripeWebhookClaim(claimData, claimToken)) {
                throw new Error('Webhook claim lost before checkout fulfillment mutation.');
              }
              const [userSnap, markerSnap] = await Promise.all([tx.get(userRef), tx.get(markerRef)]);
              if (!userSnap.exists) throw new Error("Membership subscription user does not exist.");
              if (markerSnap.exists) return;
              const current = userSnap.data() || {};
              if (isLandlord) {
                const existingLandlordSubId =
                  current.landlordSubscriptionId ||
                  (current.subscriptionType === "landlord" ? current.subscriptionId : undefined);
                if (existingLandlordSubId && existingLandlordSubId !== subscriptionId) {
                  if (["active", "trialing", "past_due", "incomplete", "paused"].includes(String(current.homeownerSubscriptionStatus || ""))) {
                    throw new Error("A different active Landlord subscription is already linked; manual reconciliation required.");
                  }
                }
              } else {
                const existingTraderSubId =
                  current.subscriptionType === "landlord" ? undefined : current.subscriptionId;
                if (existingTraderSubId && existingTraderSubId !== subscriptionId) {
                  if (["active", "trialing", "past_due", "incomplete", "paused"].includes(String(current.subscriptionStatus || ""))) {
                    throw new Error("A different active subscription is already linked; manual reconciliation required.");
                  }
                }
              }
              if (landlordPatch) {
                tx.update(userRef, {
                  ...landlordPatch,
                  updatedAt: admin.firestore.FieldValue.serverTimestamp()
                });
              } else {
                tx.update(userRef, {
                  subscriptionStatus: "active",
                  subscriptionId,
                  tierId: rawTier,
                  tier: canonicalTier,
                  cancelAtPeriodEnd: false,
                  subscriptionType: canonicalTier !== 'payg' ? 'tier' : 'standard',
                  isPro: canonicalTier !== 'payg',
                  isProInvoiceSubscriber: canonicalTier !== 'payg',
                  ...(membershipPeriodEndIso ? { currentPeriodEnd: membershipPeriodEndIso } : {}),
                  updatedAt: admin.firestore.FieldValue.serverTimestamp()
                });
              }
              tx.create(markerRef, { eventId: event.id, sessionId: session.id, subscriptionId, userId, tier: canonicalTier, type: isLandlord ? "landlord_subscription" : "membership_subscription", createdAt: admin.firestore.FieldValue.serverTimestamp() });
            });
            if (!isLandlord) {
              try {
                const pubRef = db.collection("public_profiles").doc(userId);
                const pubSnap = await pubRef.get();
                if (pubSnap.exists) {
                  await pubRef.update({
                    tierId: rawTier,
                    tier: canonicalTier,
                    updatedAt: admin.firestore.FieldValue.serverTimestamp(),
                  });
                }
              } catch { /* non-fatal public profile sync */ }
            }
          } else if (session.mode === 'payment') {
            if ((meta?.type === 'ad_wallet_topup' || meta?.type === 'banner_ad') && userId && db) {
              const topupAmount = meta?.type === 'banner_ad'
                ? (session.amount_total ? session.amount_total / 100 : Number(meta?.totalPence || 0) / 100)
                : (Number(meta?.topupAmount) || (session.amount_total ? session.amount_total / 100 : 0));
              if (topupAmount > 0) {
                // Event-scoped marker and wallet credit commit atomically. If a later
                // webhook side effect fails and Stripe retries this event, the credit
                // cannot be applied twice.
                const fulfillmentRef = db.collection("stripe_fulfillments").doc(`ad_wallet_${event.id}`);
                const walletRef = db.collection("users").doc(userId);
                await db.runTransaction(async (tx: any) => {
              const claimSnap = await tx.get(eventRef);
              const claimData = claimSnap.data() || {};
              if (!ownsStripeWebhookClaim(claimData, claimToken)) {
                throw new Error('Webhook claim lost before checkout fulfillment mutation.');
              }
                  const fulfillment = await tx.get(fulfillmentRef);
                  if (fulfillment.exists) return;
                  tx.set(walletRef, {
                    adWalletBalance: admin.firestore.FieldValue.increment(topupAmount),
                    updatedAt: admin.firestore.FieldValue.serverTimestamp()
                  }, { merge: true });
                  tx.create(fulfillmentRef, {
                    eventId: event.id,
                    sessionId: session.id,
                    intentId: session.metadata?.intentId || null,
                    userId,
                    type: "ad_wallet_topup",
                    amount: topupAmount,
                    currency: session.currency || "gbp",
                    createdAt: admin.firestore.FieldValue.serverTimestamp()
                  });
                });
              }
            } else if (meta?.type === 'mediation_stake' && meta?.jobId && db) {
              const mediationJobRef = db.collection("jobs").doc(meta.jobId);
              const mediationCardRef = db.collection("public_job_cards").doc(meta.jobId);
              const mediationFulfillmentRef = db.collection("stripe_fulfillments").doc(`mediation_stake_${session.id}`);
              await db.runTransaction(async (tx: any) => {
              const claimSnap = await tx.get(eventRef);
              const claimData = claimSnap.data() || {};
              if (!ownsStripeWebhookClaim(claimData, claimToken)) {
                throw new Error('Webhook claim lost before checkout fulfillment mutation.');
              }
                const [jobSnap, cardSnap, fulfillmentSnap] = await Promise.all([
                  tx.get(mediationJobRef), tx.get(mediationCardRef), tx.get(mediationFulfillmentRef)
                ]);
                if (!jobSnap.exists) throw new Error("Mediation stake job does not exist.");
                if (fulfillmentSnap.exists) return;
                const jobData = jobSnap.data() || {};
                const dispute = jobData.dispute || {};
                if (dispute.stakePaymentId && dispute.stakePaymentId !== session.id) {
                  throw new Error("Mediation stake is already bound to a different Checkout Session.");
                }
                if (dispute.mediationStakePaid && dispute.stakePaymentId !== session.id) {
                  throw new Error("Mediation stake is already marked paid; manual reconciliation required.");
                }
                const disputePhotos = Array.isArray(intent?.disputePhotoUrls)
                  ? intent.disputePhotoUrls.filter((u: any) => typeof u === "string" && /^https?:\/\//i.test(u)).slice(0, 8)
                  : [];
                const isPropertyDamageFlag = String(meta.isPropertyDamage || "").toLowerCase() === "true" || dispute.isPropertyDamage === true;
                tx.update(mediationJobRef, {
                  status: "disputed",
                  mediationStakePaid: true,
                  "dispute.status": "pending_arbitration",
                  "dispute.reason": meta.disputeReason || dispute.reason || "Unspecified",
                  "dispute.technicalFaultReport": meta.technicalFaultReport || dispute.technicalFaultReport || "Unspecified",
                  "dispute.isPropertyDamage": isPropertyDamageFlag,
                  "dispute.raisedBy": userId,
                  "dispute.createdAt": dispute.createdAt || admin.firestore.FieldValue.serverTimestamp(),
                  ...(disputePhotos.length > 0 ? { "dispute.photos": disputePhotos } : {}),
                  "dispute.mediationStakePaid": true,
                  "dispute.mediationStakeAmount": Number(session.amount_total || 0) / 100,
                  "dispute.stakePaymentId": session.id,
                  "dispute.paidAt": dispute.paidAt || admin.firestore.FieldValue.serverTimestamp(),
                  disputeReason: meta.disputeReason || "Unspecified",
                  technicalFaultReport: meta.technicalFaultReport || "Unspecified",
                  disputedAt: jobData.disputedAt || admin.firestore.FieldValue.serverTimestamp()
                });
                if (cardSnap.exists) {
                  tx.update(mediationCardRef, {
                    status: "disputed",
                    updatedAt: new Date().toISOString(),
                  });
                }
                tx.create(mediationFulfillmentRef, {
                  eventId: event.id,
                  sessionId: session.id,
                  intentId: session.metadata?.intentId || null,
                  userId,
                  jobId: meta.jobId,
                  amount: Number(session.amount_total || 0),
                  currency: session.currency || "gbp",
                  type: "mediation_stake",
                  createdAt: admin.firestore.FieldValue.serverTimestamp()
                });
                const { ownerIds, traderIds } = getJobParticipantIds(jobData);
                const counterpartIds = [...new Set([...ownerIds, ...traderIds])].filter(
                  (uid) => uid && uid !== userId
                );
                for (const counterpartUid of counterpartIds) {
                  tx.set(
                    db.collection("notifications").doc(`med_stake_sess_${meta.jobId}_${session.id}_${counterpartUid}`),
                    {
                      userId: counterpartUid,
                      title: "Dispute Mediation Stake Confirmed",
                      message: `A £${(Number(session.amount_total || 2500) / 100).toFixed(2)} mediation stake has been confirmed for "${jobData.title || `Job #${meta.jobId}`}". The dispute is queued for arbitration.`,
                      type: "status",
                      read: false,
                      jobId: meta.jobId,
                      link: `/job/${meta.jobId}`,
                      createdAt: admin.firestore.FieldValue.serverTimestamp(),
                    },
                    { merge: true }
                  );
                }
              });
            }
            if (meta?.type === 'boost' && meta?.jobId && db) {
              const jobRef = db.collection("jobs").doc(meta.jobId);
              const publicCardRef = db.collection("public_job_cards").doc(meta.jobId);
              const boostFulfillmentRef = db.collection("stripe_fulfillments").doc(`boost_${session.id}`);
              const isIM = meta.tier === "instant_match";
              const resolvedBoostTier = isIM ? "instant_match" : "emergency_boost";
              const matchId = `im_${session.id}`;
              const matchRef = db.collection("instant_matches").doc(matchId);
              const instantMatchFulfillmentRef = db.collection("stripe_fulfillments").doc(`instant_match_${session.id}`);
              const nowIso = new Date().toISOString();
              const currentMonthKey = getUtcMonthKey();
              const emergencyQuotaRef = userId
                ? db.collection(EMERGENCY_QUOTA_COLLECTION).doc(getEmergencyQuotaDocId(userId, currentMonthKey))
                : null;
              const livePlatformCfg = await getCachedConfig("global").catch(() => null);
              const boostDurationHours = resolveEmergencyBoostDurationHours(livePlatformCfg);
              const boostMaxRecipients = resolveEmergencyBoostMaxRecipients(livePlatformCfg);
              const boostExtraRadiusMiles = resolveEmergencyBoostExtraRadiusMiles(livePlatformCfg);
              // Strict tier separation: Emergency Boost pins top of feed for Admin durationHours;
              // Instant Match gets live 1-to-1 dispatch + auto-refund and does NOT activate 4h feed pinning.
              const boostExpiresAt = isIM
                ? null
                : new Date(Date.now() + boostDurationHours * 60 * 60 * 1000).toISOString();
              let wasDraftAwaitingBoost = false;
              let newlyActivatedBoost = false;
              let mergedJobAfterBoost: Record<string, any> | null = null;

              await db.runTransaction(async (tx: any) => {
                const claimSnap = await tx.get(eventRef);
                const claimData = claimSnap.data() || {};
                if (!ownsStripeWebhookClaim(claimData, claimToken)) {
                  throw new Error('Webhook claim lost before checkout fulfillment mutation.');
                }
                const reads: Promise<any>[] = [
                  tx.get(jobRef),
                  tx.get(boostFulfillmentRef),
                  ...(emergencyQuotaRef ? [tx.get(emergencyQuotaRef)] : []),
                  ...(isIM ? [tx.get(matchRef), tx.get(instantMatchFulfillmentRef)] : []),
                ];
                const readResults = await Promise.all(reads);
                const jobSnap = readResults[0];
                const boostMarkerSnap = readResults[1];
                let cursor = 2;
                const emergencyQuotaSnap = emergencyQuotaRef ? readResults[cursor++] : null;
                const matchSnap = isIM ? readResults[cursor++] : null;
                const imMarkerSnap = isIM ? readResults[cursor++] : null;

                if (!jobSnap.exists) throw new Error("Boost target job does not exist.");
                const jobData = jobSnap.data() || {};
                if (jobData.homeownerId && jobData.homeownerId !== userId) {
                  throw new Error("Boost payment user does not own the target job.");
                }
                wasDraftAwaitingBoost =
                  String(jobData.status || "").toLowerCase() === "draft" &&
                  jobData.awaitingBoostPayment === true;

                const shouldCreditFreeEmergencySlot = Boolean(
                  emergencyQuotaRef &&
                    jobData.emergencyFreeSlotConsumed === true &&
                    jobData.freeEmergencySlotCredited !== true &&
                    jobData.emergencyFreeSlotMonthKey === currentMonthKey
                );

                const boostJobPatch: Record<string, any> = {
                  isBoosted: !isIM,
                  boostTier: resolvedBoostTier,
                  boostExpiresAt,
                  postedDate: admin.firestore.FieldValue.serverTimestamp(),
                  isInstantMatch: isIM,
                  isEmergencyBoost: !isIM,
                  retryCount: 0,
                  fifteenMinUpgradeNotifiedAt: null,
                  updatedAt: nowIso,
                  ...(wasDraftAwaitingBoost
                    ? {
                        status: "open",
                        awaitingBoostPayment: false,
                        pendingBoostTier: null,
                        boostActivatedAt: nowIso,
                      }
                    : {}),
                  ...(shouldCreditFreeEmergencySlot ? { freeEmergencySlotCredited: true } : {}),
                };

                if (!boostMarkerSnap.exists) {
                  newlyActivatedBoost = true;
                  tx.update(jobRef, boostJobPatch);
                  if (shouldCreditFreeEmergencySlot && emergencyQuotaRef) {
                    const prevCount = emergencyQuotaSnap?.exists ? Number(emergencyQuotaSnap.data()?.count || 0) : 0;
                    const nextCount = Math.max(0, prevCount - 1);
                    tx.set(
                      emergencyQuotaRef,
                      {
                        uid: userId,
                        monthKey: currentMonthKey,
                        count: nextCount,
                        lastCreditedJobId: meta.jobId,
                        updatedAt: nowIso,
                      },
                      { merge: true }
                    );
                  }
                  tx.create(boostFulfillmentRef, {
                    eventId: event.id, sessionId: session.id,
                    intentId: session.metadata?.intentId || null,
                    userId, jobId: meta.jobId, tier: resolvedBoostTier,
                    type: "boost", createdAt: admin.firestore.FieldValue.serverTimestamp()
                  });
                }
                if (isIM && !imMarkerSnap.exists) {
                  if (!matchSnap.exists) {
                    const globalCfgSnap = await tx.get(db.collection("platform_config").doc("global")).catch(() => null);
                    const imLimits = resolveInstantMatchDispatchLimits(globalCfgSnap?.exists ? globalCfgSnap.data() : null);
                    const paymentIntentId = resolveInstantMatchPaymentIntentId(session as any, intent);
                    tx.create(matchRef, {
                      id: matchId, jobId: meta.jobId, customerId: userId || "",
                      chargeAmountPence: Number(session.amount_total || 0),
                      currency: String(session.currency || "gbp").toLowerCase(),
                      chargeTier: "instant_match", feeWaived: false,
                      status: paymentIntentId ? "searching" : "refund_review_required",
                      refundStatus: paymentIntentId ? "not_started" : "manual_review",
                      refundReviewReason: paymentIntentId ? null : "missing_or_invalid_payment_intent",
                      stripePaymentIntentId: paymentIntentId,
                      currentAttempt: 0,
                      maxAttempts: imLimits.maxAttempts,
                      attemptIntervalSeconds: imLimits.attemptIntervalSeconds,
                      createdAt: admin.firestore.FieldValue.serverTimestamp(),
                      searchingAt: admin.firestore.FieldValue.serverTimestamp()
                    });
                  }
                  tx.set(jobRef, { instantMatchId: matchId, instantMatchStatus: "searching", isInstantMatch: true }, { merge: true });
                  tx.create(instantMatchFulfillmentRef, {
                    eventId: event.id, sessionId: session.id,
                    intentId: session.metadata?.intentId || null,
                    userId, jobId: meta.jobId, type: "instant_match",
                    createdAt: admin.firestore.FieldValue.serverTimestamp()
                  });
                }
                mergedJobAfterBoost = {
                  ...jobData,
                  ...boostJobPatch,
                  ...(isIM ? { instantMatchId: matchId, instantMatchStatus: "searching" } : {}),
                };
              });

              const isPrivateDirectJob = Boolean(
                mergedJobAfterBoost?.isDirectJob === true ||
                  mergedJobAfterBoost?.visibility === "private" ||
                  mergedJobAfterBoost?.visibility === "direct"
              );

              if (!isPrivateDirectJob) {
                // The projection is a separate transaction because it is not part of
                // the monetary/job fulfillment commit. Still fence it with the event claim:
                // a worker whose lease was taken over must not publish stale projection data.
                await db.runTransaction(async (tx: any) => {
                  const claimSnap = await tx.get(eventRef);
                  const claimData = claimSnap.data() || {};
                  if (!ownsStripeWebhookClaim(claimData, claimToken)) {
                    throw new Error('Webhook claim lost before boost projection mutation.');
                  }
                  if (wasDraftAwaitingBoost && mergedJobAfterBoost) {
                    tx.set(publicCardRef, sanitizeJobToPublicCard(meta.jobId, mergedJobAfterBoost), { merge: true });
                  } else {
                    tx.set(publicCardRef, {
                      isBoosted: !isIM,
                      boostTier: resolvedBoostTier,
                      boostExpiresAt,
                      isEmergencyBoost: !isIM,
                      isInstantMatch: isIM,
                      isEmergency: Boolean(
                        mergedJobAfterBoost?.isEmergency === true ||
                          String(mergedJobAfterBoost?.urgency || "").toLowerCase() === "emergency"
                      ),
                      updatedAt: admin.firestore.FieldValue.serverTimestamp()
                    }, { merge: true });
                  }
                });
              }

              // Deliver a fresh expanded priority alert blast when Emergency Boost is activated (with immediate SMS flush)
              if (newlyActivatedBoost && !isIM && mergedJobAfterBoost) {
                const messagingClient = getFirebaseMessagingClient();
                void distributeJobLeadsAuthoritative({
                  db,
                  jobId: meta.jobId,
                  jobData: mergedJobAfterBoost,
                  callerUid: userId,
                  maxRecipients: boostMaxRecipients,
                  extraRadiusMiles: boostExtraRadiusMiles,
                  wave: 1,
                  forceRedistribute: true,
                  isPaidBoost: true,
                  onSmsEnqueued: () => processSmsQueue(),
                  dispatchFcmPush: (payload) => dispatchAuthoritativeFcmPush(db!, messagingClient, payload),
                }).catch((err) => {
                  console.warn(`[EmergencyBoostDispatch] Non-blocking priority blast failed for job ${meta.jobId}:`, err);
                });
              }
            }
            if (meta?.type === 'taxi_trip' && meta?.rideId && db) {
              await fulfillTaxiTripCheckout({
                db,
                event,
                session,
                intent,
                eventRef,
                claimToken,
              });
            }
            if (meta?.type === 'fee_settlement' && db) {
              await fulfillDriverFeeSettlementWebhook({
                db,
                event,
                session,
                intent,
                eventRef,
                claimToken,
              });
            }
            if (meta?.type === 'passenger_pending_charges' && db) {
              await fulfillPassengerPendingChargesWebhook({
                db,
                event,
                session,
                intent,
                eventRef,
                claimToken,
              });
            }
            if (meta?.type === 'milestone_funding' && meta?.jobId && meta?.quoteId && meta?.milestoneId && db) {
              const { jobId, quoteId, milestoneId } = meta;
              const quoteRef = db.collection("jobs").doc(jobId).collection("quotes").doc(quoteId);
              const jobRef = db.collection("jobs").doc(jobId);
              const milestoneFulfillmentRef = db.collection("stripe_fulfillments").doc(`milestone_${session.id}`);
              const paymentIntentId = typeof session.payment_intent === "string"
                ? session.payment_intent
                : typeof (session.payment_intent as any)?.id === "string"
                  ? (session.payment_intent as any).id
                  : session.id;
              const verifiedAmountPence = Number(session.amount_total || meta.milestoneAmountPence || 0);
              const parsedFeePence = meta.platformFeePence !== undefined ? Number(meta.platformFeePence) : undefined;
              const parsedRate = meta.appliedCommissionRate !== undefined ? Number(meta.appliedCommissionRate) : undefined;
              const parsedCapGbp = meta.commissionCapGbp !== undefined ? Number(meta.commissionCapGbp) : undefined;
              let resolvedTraderId = meta.traderId || "";
              let fundedMilestoneTitle = "Milestone";
              let newlyFunded = false;

              await db.runTransaction(async (tx: any) => {
                const claimSnap = await tx.get(eventRef);
                const claimData = claimSnap.data() || {};
                if (!ownsStripeWebhookClaim(claimData, claimToken)) {
                  throw new Error('Webhook claim lost before milestone funding mutation.');
                }
                const [jobSnap, quoteSnap, fulfillmentSnap] = await Promise.all([
                  tx.get(jobRef),
                  tx.get(quoteRef),
                  tx.get(milestoneFulfillmentRef),
                ]);
                if (fulfillmentSnap.exists) return;
                if (!jobSnap.exists || !quoteSnap.exists) {
                  throw new Error("Milestone funding target job or quote does not exist.");
                }
                const jobData = jobSnap.data() || {};
                const quoteData = quoteSnap.data() || {};
                const ownerId = jobData.homeownerId || jobData.userId;
                if (ownerId && userId && ownerId !== userId) {
                  throw new Error("Milestone funding checkout user does not own the target job.");
                }
                resolvedTraderId = meta.traderId || quoteData.tradespersonId || "";
                const milestones = Array.isArray(quoteData.milestones) ? quoteData.milestones : [];
                const targetMs = milestones.find((m: any) => m.id === milestoneId);
                if (!targetMs) {
                  throw new Error("Milestone funding target milestone not found on quote.");
                }
                fundedMilestoneTitle = targetMs.title || "Milestone";
                const updatedMilestones = milestones.map((m: any) => {
                  if (m.id === milestoneId) {
                    const feeVal =
                      parsedFeePence !== undefined && Number.isFinite(parsedFeePence) && parsedFeePence >= 0
                        ? Math.round(parsedFeePence)
                        : undefined;
                    return {
                      ...m,
                      status: m.status === "pending" || !m.status ? "funded" : m.status,
                      fundedAt: m.fundedAt || new Date().toISOString(),
                      stripePaymentIntentId: paymentIntentId,
                      isDestinationCharge: true,
                      ...(feeVal !== undefined ? { platformFeePence: feeVal, netPayoutPence: Math.max(0, verifiedAmountPence - feeVal) } : {}),
                      ...(parsedRate !== undefined && Number.isFinite(parsedRate) ? { appliedCommissionRate: parsedRate } : {}),
                      ...(parsedCapGbp !== undefined && Number.isFinite(parsedCapGbp) ? { commissionCapGbp: parsedCapGbp } : {}),
                    };
                  }
                  return m;
                });
                const allMilestonesFunded =
                  updatedMilestones.length > 0 &&
                  updatedMilestones.every((m: any) => ["funded", "submitted", "approved", "released"].includes(String(m.status || "").toLowerCase()));
                tx.update(quoteRef, { milestones: updatedMilestones, updatedAt: new Date().toISOString() });
                tx.update(jobRef, {
                  paymentStatus: allMilestonesFunded ? "funded" : "partially_funded",
                  updatedAt: new Date().toISOString(),
                });
                tx.create(milestoneFulfillmentRef, {
                  eventId: event.id,
                  sessionId: session.id,
                  paymentIntentId,
                  intentId: session.metadata?.intentId || null,
                  userId,
                  jobId,
                  quoteId,
                  milestoneId,
                  traderId: resolvedTraderId,
                  amountPence: verifiedAmountPence,
                  ...(parsedFeePence !== undefined && Number.isFinite(parsedFeePence) ? { platformFeePence: Math.round(parsedFeePence) } : {}),
                  type: "milestone_funding",
                  createdAt: admin.firestore.FieldValue.serverTimestamp(),
                });
                newlyFunded = true;
              });

              if (newlyFunded && verifiedAmountPence > 0) {
                await PaymentLedgerEngine.recordEscrowFunding(db, {
                  jobId,
                  milestoneId,
                  paymentIntentId,
                  idempotencyKey: `stripe_fund_${session.id}`,
                  customerId: userId || "",
                  traderId: resolvedTraderId || "trader",
                  verifiedAmount: verifiedAmountPence,
                  currency: String(session.currency || "gbp").toLowerCase(),
                  ...(parsedFeePence !== undefined && Number.isFinite(parsedFeePence) ? { platformFeePence: Math.round(parsedFeePence) } : {}),
                  ...(parsedRate !== undefined && Number.isFinite(parsedRate) ? { appliedCommissionRate: parsedRate } : {}),
                  ...(parsedCapGbp !== undefined && Number.isFinite(parsedCapGbp) ? { commissionCapGbp: parsedCapGbp } : {}),
                });
                if (resolvedTraderId) {
                  await db.collection("notifications").doc(`ms_fund_${session.id}_${resolvedTraderId}`).set({
                    userId: resolvedTraderId,
                    title: "Milestone Funded! 💰",
                    message: `Homeowner funded "${fundedMilestoneTitle}". You can now start work!`,
                    type: "status",
                    link: `/job/${jobId}`,
                    read: false,
                    createdAt: admin.firestore.FieldValue.serverTimestamp(),
                  }, { merge: true });
                }
              }
            }
          }
        await transitionCheckoutIntentState({
          db,
          intentId: session.metadata.intentId,
          nextStatus: "completed",
          eventId: event.id,
          sessionId: session.id,
          paymentIntentId: typeof session.payment_intent === "string"
            ? session.payment_intent
            : typeof (session.payment_intent as any)?.id === "string"
              ? (session.payment_intent as any).id
              : undefined,
          eventRef,
          claimToken,
          ownsClaimFn: ownsStripeWebhookClaim,
        });
      }
      if (event.type === "checkout.session.expired") {
        const session = event.data.object as Stripe.Checkout.Session;
        const intentId = typeof session.metadata?.intentId === "string" ? session.metadata.intentId.trim() : "";
        let resolvedIntentId = intentId;
        if (!resolvedIntentId && session.id && db) {
          const matchedIntent = await db.collection("payment_intents").where("checkoutSessionId", "==", session.id).limit(1).get();
          if (!matchedIntent.empty) {
            resolvedIntentId = matchedIntent.docs[0].id;
          }
        }
        if (resolvedIntentId && db) {
          await transitionCheckoutIntentState({
            db,
            intentId: resolvedIntentId,
            nextStatus: "expired",
            eventId: event.id,
            sessionId: session.id,
            eventRef,
            claimToken,
            ownsClaimFn: ownsStripeWebhookClaim,
          });
        }
      }
      // Reconcile each individual Stripe refund against the original completed ledger entry.
      if (event.type === "charge.refunded" || event.type === "refund.updated") {
        // charge.refunded can arrive while an individual refund is still pending.
        // refund.updated refreshes the Charge; both event types then reconcile the complete Stripe refund list.
        const refundUpdate = event.type === "refund.updated" ? event.data.object as Stripe.Refund : null;
        const charge = refundUpdate
          ? await stripeClient.charges.retrieve(typeof refundUpdate.charge === "string" ? refundUpdate.charge : refundUpdate.charge.id)
          : event.data.object as Stripe.Charge;
        const chargePaymentIntent = typeof charge.payment_intent === "string" ? charge.payment_intent : charge.payment_intent?.id || null;
        const refundPaymentIntent = refundUpdate
          ? (typeof refundUpdate.payment_intent === "string" ? refundUpdate.payment_intent : refundUpdate.payment_intent?.id || null)
          : null;
        const paymentIntentId = chargePaymentIntent || refundPaymentIntent;
        const eventRefundRef = db.collection("refund_events").doc(`ref_${event.id}`);
        if (!ownsStripeWebhookClaim((await eventRef.get()).data() || {}, claimToken)) throw new Error("Webhook claim lost before refund reconciliation.");
        if (!paymentIntentId) {
          await db.collection("refund_review").doc(`charge_${charge.id}`).set({
            chargeId: charge.id, amountRefunded: charge.amount_refunded, currency: charge.currency,
            reason: "charge_refund_missing_payment_intent_reference", status: "requires_review", sourceEventId: event.id,
            updatedAt: admin.firestore.FieldValue.serverTimestamp()
          }, { merge: true });
          await eventRefundRef.set({ chargeId: charge.id, amountRefunded: charge.amount_refunded, currency: charge.currency,
            status: "requires_review", requiresReview: true, reason: "charge_refund_missing_payment_intent_reference",
            sourceEventId: event.id, updatedAt: admin.firestore.FieldValue.serverTimestamp() }, { merge: true });
        } else {
          // Always retrieve the complete Charge refund list; the embedded Charge expansion is only a partial page.
          const { refunds, pagesScanned: refundPagesScanned } = await listAllChargeRefunds(stripeClient, charge.id);
          let requiresReview = false;
          await eventRefundRef.set({ chargeId: charge.id, paymentIntentId, amountRefunded: charge.amount_refunded,
            currency: charge.currency, refundIds: refunds.map(refund => refund.id), status: "reconciliation_started",
            createdAt: admin.firestore.FieldValue.serverTimestamp() }, { merge: true });
          const ledger = await db.collection("payment_ledger").where("transactionId", "==", paymentIntentId).get();
          const preferred = ledger.docs.filter((doc: any) => doc.data()?.status === "completed" && doc.data()?.type === "ESCROW_DEPOSIT");
          const eligible = preferred.length ? preferred : ledger.docs.filter((doc: any) => doc.data()?.status === "completed" && doc.data()?.type === "PLATFORM_COMMISSION");
          if (!refunds.length && charge.amount_refunded > 0) {
            requiresReview = true;
            await db.collection("refund_review").doc(`charge_${charge.id}`).set({ chargeId: charge.id, paymentIntentId,
              amountRefunded: charge.amount_refunded, currency: charge.currency,
              reason: "charge_refunded_event_has_no_individual_refund_objects", status: "requires_review", sourceEventId: event.id,
              updatedAt: admin.firestore.FieldValue.serverTimestamp() }, { merge: true });
          }
          for (const refund of refunds) {
            const refundChargeId = typeof refund.charge === "string" ? refund.charge : refund.charge?.id || null;
            const refundPi = typeof refund.payment_intent === "string" ? refund.payment_intent : refund.payment_intent?.id || null;
            const reviewRef = db.collection("refund_review").doc(refund.id);
            if (refundChargeId !== charge.id || refundPi !== paymentIntentId || String(refund.currency || "").toLowerCase() !== String(charge.currency || "").toLowerCase() || eligible.length !== 1) {
              requiresReview = true;
              await reviewRef.set({ refundId: refund.id, chargeId: charge.id, paymentIntentId,
                amountPence: refund.amount, currency: refund.currency,
                candidateLedgerEntryIds: eligible.map((doc: any) => doc.id),
                reason: refundChargeId !== charge.id || refundPi !== paymentIntentId || String(refund.currency || "").toLowerCase() !== String(charge.currency || "").toLowerCase()
                  ? "refund_charge_payment_intent_or_currency_mismatch" : eligible.length === 0
                    ? "no_matching_completed_original_payment_ledger_entry" : "multiple_matching_original_payment_ledger_entries",
                status: "requires_review", sourceEventId: event.id, updatedAt: admin.firestore.FieldValue.serverTimestamp() }, { merge: true });
              continue;
            }
            try {
              await recordConfirmedRefund(db, { refundId: refund.id, chargeId: charge.id, paymentIntentId,
                originalLedgerEntryId: eligible[0].id, amountPence: refund.amount, currency: refund.currency,
                stripeRefundStatus: refund.status || "unknown", operationId: refund.metadata?.refundOperationId || undefined, reason: refund.reason || null });
              await reviewRef.delete().catch(() => undefined);
            } catch (refundError: any) {
              if (![400, 404, 409].includes(Number(refundError?.statusCode))) throw refundError;
              requiresReview = true;
              await reviewRef.set({ refundId: refund.id, chargeId: charge.id, paymentIntentId,
                originalLedgerEntryId: eligible[0].id, amountPence: refund.amount, currency: refund.currency,
                reason: refundError.message || "refund_reconciliation_conflict", status: "requires_review",
                sourceEventId: event.id, updatedAt: admin.firestore.FieldValue.serverTimestamp() }, { merge: true });
            }
          }
          // The full Stripe list was retrieved successfully, so clear any stale pagination-only review marker.
          await db.collection("refund_review").doc(`charge_${charge.id}_pagination`).delete().catch(() => undefined);
          const requiresPaginationReview = false;
          if (!ownsStripeWebhookClaim((await eventRef.get()).data() || {}, claimToken)) throw new Error("Webhook claim lost before refund event completion.");
          await eventRefundRef.set({ status: getRefundEventReconciliationStatus(requiresReview, requiresPaginationReview),
            requiresReview, reconciledRefundCount: refunds.length, refundPagesScanned, requiresPaginationReview,
            reconciledAt: admin.firestore.FieldValue.serverTimestamp() }, { merge: true });
        }
      }
      // Mediation stake & general Checkout intent terminal transition handling
      if (
        event.type === "payment_intent.succeeded" ||
        event.type === "payment_intent.payment_failed" ||
        event.type === "payment_intent.canceled"
      ) {
        const pi = event.data.object as Stripe.PaymentIntent;
        const meta = pi.metadata || {};
        if (meta.type === "mediation_stake" && event.type !== "payment_intent.canceled") {
          const isSuccess = event.type === "payment_intent.succeeded";
          const cachedGlobalCfg = await getCachedConfig("global").catch(() => null);
          const dynamicStakeGbp = Number(cachedGlobalCfg?.paidAddons?.milestoneEscrow?.homeownerMediationStake);
          const expectedStakePence = Number.isFinite(dynamicStakeGbp) && dynamicStakeGbp > 0
            ? Math.round(dynamicStakeGbp * 100)
            : 2500;
          if (!meta.jobId || !meta.paymentAttemptId || !meta.userId || pi.currency !== "gbp" || pi.amount !== expectedStakePence) {
            await db.runTransaction(async (tx: any) => {
              const claim = await tx.get(eventRef);
              if (!ownsStripeWebhookClaim(claim.data() || {}, claimToken)) throw new Error("Webhook claim lost before rejecting mediation payment.");
              tx.update(eventRef, { status: "rejected", rejectionReason: isSuccess ? "invalid_mediation_stake_success_metadata_or_amount" : "invalid_mediation_stake_failure_metadata_or_amount", rejectedAt: admin.firestore.FieldValue.serverTimestamp() });
            });
            return res.status(400).send("Invalid mediation stake payment");
          }
          if (!ownsStripeWebhookClaim((await eventRef.get()).data() || {}, claimToken)) throw new Error("Webhook claim lost before mediation payment mutation.");
          if (isSuccess) {
            await confirmMediationStakePayment(db, { jobId: meta.jobId, userId: meta.userId, attemptId: meta.paymentAttemptId, paymentIntentId: pi.id, serverTimestamp: () => admin.firestore.FieldValue.serverTimestamp() });
          } else {
            await recordMediationStakePaymentFailure(db, { jobId: meta.jobId, userId: meta.userId, attemptId: meta.paymentAttemptId, paymentIntentId: pi.id, paymentIntentStatus: pi.status, lastPaymentError: pi.last_payment_error?.message || "Payment attempt failed", serverTimestamp: () => admin.firestore.FieldValue.serverTimestamp() });
            await db.collection("failed_payments").doc(`fail_${event.id}`).set({ paymentIntentId: pi.id, lastError: pi.last_payment_error?.message || "Failed", status: "failed", createdAt: admin.firestore.FieldValue.serverTimestamp() }, { merge: true });
          }
        } else if (
          (event.type === "payment_intent.payment_failed" || event.type === "payment_intent.canceled") &&
          db
        ) {
          let resolvedIntentId = typeof meta.intentId === "string" ? meta.intentId.trim() : "";
          if (!resolvedIntentId && pi.id) {
            const matchedIntent = await db.collection("payment_intents").where("paymentIntentId", "==", pi.id).limit(1).get();
            if (!matchedIntent.empty) resolvedIntentId = matchedIntent.docs[0].id;
          }
          if (resolvedIntentId) {
            await transitionCheckoutIntentState({
              db,
              intentId: resolvedIntentId,
              nextStatus: "failed",
              eventId: event.id,
              paymentIntentId: pi.id,
              failureReason:
                pi.last_payment_error?.message ||
                (event.type === "payment_intent.canceled" ? "Payment intent canceled" : "Payment attempt failed"),
              eventRef,
              claimToken,
              ownsClaimFn: ownsStripeWebhookClaim,
            });
          }
          if (event.type === "payment_intent.payment_failed") {
            await db.collection("failed_payments").doc(`fail_${event.id}`).set({
              paymentIntentId: pi.id,
              lastError: pi.last_payment_error?.message || "Failed",
              status: "failed",
              createdAt: admin.firestore.FieldValue.serverTimestamp(),
            }, { merge: true });
          }
        }
      }

      // Synchronize product entitlements from the current Stripe subscription state.
      // Invoice events are triggers only: payment events never grant access by themselves.
      if (isStripeSubscriptionLifecycleEventType(event.type)) {
        const payload = event.data.object as any;
        const isSubscriptionDeleted = event.type === "customer.subscription.deleted";
        const subscriptionId = event.type.startsWith("customer.subscription.")
          ? String(payload.id || "")
          : extractInvoiceSubscriptionId(payload);
        if (subscriptionId) {
          // Use Stripe's live state for update/invoice events; the deleted event itself
          // is terminal. A replaced subscription ID is never allowed to update the new one.
          const subscription = isSubscriptionDeleted
            ? payload as Stripe.Subscription
            : await stripeClient.subscriptions.retrieve(subscriptionId);
          const products = [
            { key: "membership", idField: "subscriptionId", lastCreated: "subscriptionLastEventCreated", lastId: "subscriptionLastEventId" },
            { key: "landlord", idField: "landlordSubscriptionId", lastCreated: "homeownerSubscriptionLastEventCreated", lastId: "homeownerSubscriptionLastEventId" },
            { key: "gold_driver", idField: "driverSubscriptionId", lastCreated: "driverSubscriptionLastEventCreated", lastId: "driverSubscriptionLastEventId" },
            { key: "driver_bookkeeping", idField: "driverBookkeepingSubscriptionId", lastCreated: "driverBookkeepingSubscriptionLastEventCreated", lastId: "driverBookkeepingSubscriptionLastEventId" },
            { key: "exclusive_leads", idField: "exclusiveSubscriptionId", lastCreated: "exclusiveSubscriptionLastEventCreated", lastId: "exclusiveSubscriptionLastEventId" },
            { key: "video_pro", idField: "videoProSubscriptionId", lastCreated: "videoProSubscriptionLastEventCreated", lastId: "videoProSubscriptionLastEventId" },
            { key: "appointments", idField: "appointmentsSubscriptionId", lastCreated: "appointmentsSubscriptionLastEventCreated", lastId: "appointmentsSubscriptionLastEventId" },
            { key: "site_visit", idField: "siteVisitSubscriptionId", lastCreated: "siteVisitSubscriptionLastEventCreated", lastId: "siteVisitSubscriptionLastEventId" },
            { key: "bookkeeping", idField: "bookkeepingStripeSubscriptionId", lastCreated: "bookkeepingSubscriptionLastEventCreated", lastId: "bookkeepingSubscriptionLastEventId" },
            { key: "gotham_saas", idField: "gothamSubscriptionId", lastCreated: "gothamSubscriptionLastEventCreated", lastId: "gothamSubscriptionLastEventId" }
          ];
          const matches = await Promise.all(products.map(async (product) => {
            const snap = await db.collection("users").where(product.idField, "==", subscriptionId).limit(2).get();
            if (snap.size > 1) {
              throw new Error("Stripe subscription is linked to multiple users for " + product.key + "; manual reconciliation required.");
            }
            return snap.empty ? null : { product, userDoc: snap.docs[0] };
          }));
          const linked = matches.filter((entry: any) => entry !== null) as Array<{ product: any; userDoc: any }>;
          const resolved = resolveSubscriptionProductMatch(linked);
          if (resolved) {
            const { product, userDoc } = resolved;
            const eventCreated = Number(event.created || 0);
            let publicSyncPatch: Record<string, any> | null = null;
            await db.runTransaction(async (tx: any) => {
              const claimSnap = await tx.get(eventRef);
              const claimData = claimSnap.data() || {};
              if (!ownsStripeWebhookClaim(claimData, claimToken)) {
                throw new Error('Webhook claim lost before checkout fulfillment mutation.');
              }
              const latest = await tx.get(userDoc.ref);
              if (!latest.exists) return;
              const current = latest.data() || {};
              if (current[product.idField] !== subscriptionId) return;
              // Event ordering is tracked independently for each product subscription.
              if (Number(current[product.lastCreated] || 0) > eventCreated) return;
              const lifecyclePatch = buildSubscriptionLifecyclePatch(product.key, subscription as any, isSubscriptionDeleted);
              const patch: Record<string, any> = {
                ...lifecyclePatch,
                [product.lastCreated]: eventCreated,
                [product.lastId]: event.id,
                updatedAt: admin.firestore.FieldValue.serverTimestamp()
              };
              if (product.key === "appointments" && typeof lifecyclePatch.hasAppointmentsAddon === "boolean") {
                const nextApptSettings = {
                  ...(current.appointmentSettings || {}),
                  enabled: lifecyclePatch.hasAppointmentsAddon,
                };
                patch.appointmentSettings = nextApptSettings;
                publicSyncPatch = { appointmentSettings: nextApptSettings };
              }
              if (product.key === "membership" && lifecyclePatch.tierId) {
                publicSyncPatch = { tierId: lifecyclePatch.tierId, tier: lifecyclePatch.tier || "payg" };
              } else if (product.key === "video_pro" && typeof lifecyclePatch.hasVerifiedVideoProSubscription === "boolean") {
                publicSyncPatch = { hasVerifiedVideoProSubscription: lifecyclePatch.hasVerifiedVideoProSubscription };
              }
              tx.update(userDoc.ref, patch);
            });
            if (publicSyncPatch) {
              try {
                const pubRef = db.collection("public_profiles").doc(userDoc.id);
                const pubSnap = await pubRef.get();
                if (pubSnap.exists) {
                  await pubRef.update({
                    ...publicSyncPatch,
                    updatedAt: admin.firestore.FieldValue.serverTimestamp(),
                  });
                }
              } catch { /* non-fatal public profile sync */ }
            }
            if (product.key === "membership") {
              try {
                const refreshed = await userDoc.ref.get();
                const refreshedData = refreshed.exists ? refreshed.data() || {} : {};
                const nextTier = String(refreshedData.tier || refreshedData.tierId || "payg");
                await reconcileSiteVisitTierDiscount({
                  db,
                  stripe: stripeClient,
                  uid: userDoc.id,
                  newCoreTier: nextTier,
                });
              } catch { /* non-fatal site visit tier discount reconciliation */ }
            }
            // Non-blocking AnyTrader Bookkeeping renewal expense capture (strictly excludes AnyRoller gold_driver)
            if (
              event.type === "invoice.payment_succeeded" &&
              product.key !== "gold_driver" &&
              payload?.id &&
              Number(payload?.amount_paid || 0) > 0
            ) {
              const firstLineDesc =
                Array.isArray(payload?.lines?.data) && payload.lines.data[0]?.description
                  ? String(payload.lines.data[0].description)
                  : `AnyTrader ${product.key.replace(/_/g, " ")} Renewal`;
              await recordPlatformBillingChargeForBookkeeping({
                db,
                ownerUid: userDoc.id,
                stripeInvoiceId: String(payload.id),
                stripeSubscriptionId: subscriptionId,
                amountPence: Number(payload.amount_paid || 0),
                vatPence: Number(payload.tax || 0),
                chargeType: product.key,
                description: firstLineDesc,
                paidAtIso: payload.status_transitions?.paid_at
                  ? new Date(Number(payload.status_transitions.paid_at) * 1000).toISOString()
                  : new Date().toISOString(),
              });
            }
          }
        }
      }

      // Chargeback & card dispute lifecycle (AT-PAY-16)
      if (isStripeChargebackEventType(event.type)) {
        if (!ownsStripeWebhookClaim((await eventRef.get()).data() || {}, claimToken)) {
          throw new Error("Webhook claim lost before chargeback processing.");
        }
        await processStripeChargebackEvent(db, event as any);
      }

      // Stripe Connect capability / payouts_enabled synchronization (AT-PAY-10)
      if (event.type === "account.updated") {
        await reconcileStripeAccountUpdatedWebhook({
          db,
          eventId: event.id,
          eventCreated: Number(event.created || 0),
          account: event.data.object as Stripe.Account,
          eventRef,
          claimToken,
          ownsClaimFn: ownsStripeWebhookClaim,
        });
      }

      // Completion is fenced: an expired worker cannot complete a successor's claim.
      const completionResult = await markStripeEventCompleted(db, event.id, assignedWorkerId, claimToken);
      if (!completionResult.success) {
        throw new Error("Webhook claim lost before completion; reconciliation required.");
      }
      res.status(200).json({ received: true });
    } catch (err: any) {
      console.error("Webhook processing error:", err.message);
      if (db) {
        let rawEventId = event?.id;
        if (!rawEventId && req.body && Buffer.isBuffer(req.body)) {
          try {
            const parsed = JSON.parse(req.body.toString('utf8'));
            rawEventId = parsed.id;
          } catch (_) {}
        }
        if (rawEventId) {
          await markStripeEventFailed(db, rawEventId, err.message, assignedWorkerId, claimToken)
            .catch(e => console.error("Could not update failed status", e));
        }
      }
      res.status(500).json({ error: 'Webhook processing failed' });
    }
  });

  // AT-ADMIN-OPS-07: Do NOT mount 10MB JSON parser before auth/rate-limiting on /api/gemini/call.
  // Skip the default 1MB parser for /api/gemini/call so requireAuth + aiLimiter execute first on that route.
  const defaultJsonParser = express.json({ limit: "1mb" });
  const geminiJsonParser = express.json({ limit: "10mb" });
  app.use((req, res, next) => {
    if (req.path === "/api/gemini/call" || req.path === "/api/bookkeeping/ai/scan-receipt") {
      return next();
    }
    return defaultJsonParser(req, res, next);
  });

  // API Routes
  app.get("/api/health", (req, res) => {
    if (!isApplicationReady) {
      if (bootstrapError) {
        const isExpectedCredentialBoundary =
          bootstrapError.includes("PERMISSION_DENIED") ||
          bootstrapError.includes("UNAUTHENTICATED") ||
          bootstrapError.includes("Could not load the default credentials");
        if (!isExpectedCredentialBoundary) {
          console.warn("[/api/health] Degraded readiness notice:", bootstrapError);
        }
      }
      return res.status(200).json({
        status: "degraded",
        ready: true,
        bootstrapReady: false,
        message: "AnyTrader UK API running (client SPA mode active)"
      });
    }
    res.json({ status: "ok", ready: true, bootstrapReady: true, message: "AnyTrader UK API is running and ready" });
  });

  // AT-07: Live Runtime Readiness Probe (executes bounded Firestore read + invariant check)
  app.get("/api/ready", async (req, res) => {
    try {
      const report = await runtimeReadinessGate.refreshReadiness(true);
      const httpStatus = report.ready ? 200 : 503;
      return res.status(httpStatus).json({
        ready: report.ready,
        overallStatus: report.overallStatus,
        productionApprovalGranted: report.productionApprovalGranted,
        databaseProbe: report.databaseProbe,
        environment: report.environment,
        timestamp: report.timestamp,
      });
    } catch (err: any) {
      return res.status(503).json({
        ready: false,
        overallStatus: "NO_GO",
        productionApprovalGranted: false,
        error: "Runtime readiness probe failed",
        timestamp: new Date().toISOString(),
      });
    }
  });

  app.get("/api/maintenance/status", async (req, res) => {
    const maintenanceMode = await isMaintenanceModeActive({ db });
    res.json({ maintenanceMode });
  });

  // AT-07: Self-healing production readiness gate protecting /api/* routes when preflight/DB probe fails
  app.use(runtimeReadinessGate.middleware());

  app.post("/api/admin/maintenance", requireAdmin, requireAdminTier("super_admin", "toggling maintenance mode"), async (req, res) => {
    try {
      if (!db) throw new BadRequestError("Database service unavailable");
      const maintenanceMode = req.body?.maintenanceMode;
      if (typeof maintenanceMode !== "boolean") {
        throw new BadRequestError("maintenanceMode boolean is required.");
      }
      const adminUser = (req as any).user;
      await db.collection("platform_config").doc("global").set({
        maintenanceMode,
        maintenanceModeStartedAt: maintenanceMode ? admin.firestore.FieldValue.serverTimestamp() : null,
        maintenanceModeUpdatedBy: adminUser?.email || adminUser?.uid || "Admin",
        updatedAt: admin.firestore.FieldValue.serverTimestamp(),
        updatedBy: adminUser?.uid || null,
      }, { merge: true });
      invalidateMaintenanceCache(maintenanceMode);

      await db.collection("admin_audit_logs").add({
        action: "toggle_maintenance",
        targetId: "global",
        targetType: "config",
        details: `Turned maintenance mode ${maintenanceMode ? "ON" : "OFF"}`,
        adminUid: adminUser?.uid || null,
        adminEmail: adminUser?.email || null,
        timestamp: admin.firestore.FieldValue.serverTimestamp(),
      });

      res.json({ success: true, maintenanceMode });
    } catch (err: any) {
      sendHttpError(res, err, req);
    }
  });

  // Append-only server-authoritative admin audit logging (AT-ADMIN-AUDIT-01)
  app.post("/api/admin/audit-logs", requireAdmin, async (req, res) => {
    try {
      if (!db) throw new BadRequestError("Database service unavailable");
      const adminUser = (req as any).user;
      const action = String(req.body?.action || "").trim();
      const targetId = String(req.body?.targetId || "").trim();
      const targetType = String(req.body?.targetType || "").trim();
      const details = String(req.body?.details || "").trim();
      if (!action || !targetId || !targetType) {
        throw new BadRequestError("action, targetId, and targetType are required.");
      }
      const docRef = db.collection("audit_logs").doc();
      await docRef.set({
        id: docRef.id,
        adminId: adminUser?.uid || null,
        adminEmail: adminUser?.email || null,
        action: action.slice(0, 120),
        targetId: targetId.slice(0, 200),
        targetType: targetType.slice(0, 80),
        details: details.slice(0, 2000),
        ipAddress: req.ip || null,
        immutable: true,
        createdAt: admin.firestore.FieldValue.serverTimestamp(),
      });
      res.status(201).json({ success: true, id: docRef.id });
    } catch (err: any) {
      sendHttpError(res, err, req);
    }
  });

  app.post("/api/admin/login-audit", requireAdmin, async (req, res) => {
    try {
      if (!db) throw new BadRequestError("Database service unavailable");
      const adminUser = (req as any).user;
      const docRef = db.collection("admin_login_audits").doc();
      await docRef.set({
        id: docRef.id,
        adminUid: adminUser?.uid || null,
        adminEmail: adminUser?.email || String(req.body?.adminEmail || ""),
        timeZone: String(req.body?.timeZone || "UTC").slice(0, 80),
        userAgent: String(req.headers["user-agent"] || req.body?.userAgent || "").slice(0, 500),
        platform: String(req.body?.platform || "").slice(0, 120),
        ipAddress: req.ip || String(req.body?.clientIp || "").slice(0, 100),
        pinVerified: Boolean(req.body?.pinVerified),
        status: String(req.body?.status || "VERIFIED_UNLOCK").slice(0, 60),
        immutable: true,
        createdAt: admin.firestore.FieldValue.serverTimestamp(),
      });
      res.status(201).json({ success: true, id: docRef.id });
    } catch (err: any) {
      sendHttpError(res, err, req);
    }
  });

  // Global Maintenance / Emergency Stop Gate (AT-ADMIN-OPS-01)
  app.use(
    "/api",
    createMaintenanceEmergencyStopMiddleware({
      getDb: () => db,
      verifyTokenFn: verifyTokenSafely,
      checkIsAdminFn: checkIsAdmin,
    })
  );

  // Free membership selection is server-authoritative; clients cannot write subscription entitlements.
  app.post("/api/select-free-tier", requireAuth, paymentLimiter, async (req, res) => {
    try {
      if (!db) throw new BadRequestError("Database service unavailable");
      const userId = String((req as any).user?.uid || "");
      if (!userId) throw new ForbiddenError("Authenticated user is required.");
      const tierName = String(req.body?.tierName || "").trim().toLowerCase();
      const userRef = db.collection("users").doc(userId);
      const userSnap = await userRef.get();
      if (!userSnap.exists) throw new NotFoundError("User profile not found.");
      const userData = userSnap.data() || {};
      const { globalTiers } = await getDynamicFirestoreConfigs(db);

      const eligibility = resolveFreeTierAccountEligibility(userData, tierName);
      if (!eligibility.allowed || !eligibility.bucket) {
        throw new ForbiddenError(eligibility.reason || "This account cannot select the requested free tier.");
      }

      if (eligibility.bucket === "homeowner") {
        const configuredPrice = globalTiers?.providerModels?.homeowners?.tiers?.standard?.price;
        if (configuredPrice !== undefined && Number(configuredPrice) !== 0) {
          throw new ForbiddenError("The Standard Homeowner tier is not currently configured as free.");
        }
        const activeLandlordSubId = userData.landlordSubscriptionId || (userData.subscriptionType === "landlord" ? userData.subscriptionId : undefined);
        if (activeLandlordSubId &&
            !isTerminalSubscriptionStatus(userData.homeownerSubscriptionStatus)) {
          throw new ConflictError("Cancel the active Landlord subscription before selecting the free tier.");
        }
        await db.runTransaction(async (tx: any) => {
          const latest = await tx.get(userRef);
          if (!latest.exists) throw new NotFoundError("User profile not found.");
          const current = latest.data() || {};
          const latestLandlordSubId = current.landlordSubscriptionId || (current.subscriptionType === "landlord" ? current.subscriptionId : undefined);
          if (latestLandlordSubId &&
              !isTerminalSubscriptionStatus(current.homeownerSubscriptionStatus)) {
            throw new ConflictError("Cancel the active Landlord subscription before selecting the free tier.");
          }
          tx.update(userRef, {
            isLandlord: false,
            homeownerTierId: "standard",
            homeownerSubscriptionStatus: "free",
            homeownerCancelAtPeriodEnd: false,
            homeownerCurrentPeriodEnd: admin.firestore.FieldValue.delete(),
            updatedAt: admin.firestore.FieldValue.serverTimestamp()
          });
        });
        return res.json({ success: true, fields: {
          isLandlord: false,
          homeownerTierId: "standard",
          homeownerSubscriptionStatus: "free",
          homeownerCancelAtPeriodEnd: false
        }});
      }

      if (userData.subscriptionType !== "landlord" && userData.subscriptionId &&
          !isTerminalSubscriptionStatus(userData.subscriptionStatus)) {
        throw new ConflictError("Cancel the active membership subscription before selecting the free tier.");
      }
      await db.runTransaction(async (tx: any) => {
        const latest = await tx.get(userRef);
        if (!latest.exists) throw new NotFoundError("User profile not found.");
        const current = latest.data() || {};
        if (current.subscriptionType !== "landlord" && current.subscriptionId &&
            !isTerminalSubscriptionStatus(current.subscriptionStatus)) {
          throw new ConflictError("Cancel the active membership subscription before selecting the free tier.");
        }
        tx.update(userRef, {
          tierId: "Free Explorer",
          tier: "payg",
          subscriptionStatus: "free",
          subscriptionType: "standard",
          isPro: false,
          isProInvoiceSubscriber: false,
          cancelAtPeriodEnd: false,
          currentPeriodEnd: admin.firestore.FieldValue.delete(),
          updatedAt: admin.firestore.FieldValue.serverTimestamp()
        });
      });
      try {
        const pubRef = db.collection("public_profiles").doc(userId);
        const pubSnap = await pubRef.get();
        if (pubSnap.exists) {
          await pubRef.update({
            tierId: "Free Explorer",
            tier: "payg",
            updatedAt: admin.firestore.FieldValue.serverTimestamp(),
          });
        }
      } catch { /* non-fatal public profile sync */ }
      res.json({ success: true, fields: {
        tierId: "Free Explorer",
        tier: "payg",
        subscriptionStatus: "free",
        isPro: false,
        isProInvoiceSubscriber: false,
        cancelAtPeriodEnd: false
      }});
    } catch (error: any) {
      console.error("Select Free Tier Error:", error);
      sendHttpError(res, error, req);
    }
  });

  // Stripe Checkout Session (Server-Authoritative Pricing & Stripe Connect Routing)
  app.post("/api/create-checkout-session", requireAppCheck, requireAuth, paymentLimiter, paymentAttemptAbuseLimiter, async (req, res) => {
    try {
      const authUid = (req as any).user.uid;
      const { successUrl, cancelUrl } = req.body;
      const userId = authUid; // Derive strictly from verified Firebase token
      const appUrl = getAuthoritativeAppUrl();

      const finalSuccessUrl = sanitizeRedirectUrl(successUrl, appUrl, `/profile?session_id={CHECKOUT_SESSION_ID}`);
      const finalCancelUrl = sanitizeRedirectUrl(cancelUrl, appUrl, `/profile`);

      // 1. Resolve strictly server-authoritative pricing and Stripe Connect routing
      // Completely bypasses and ignores client-provided price_data to prevent price manipulation
      const authoritativeResult = await resolveAuthoritativeLineItem(req.body, authUid, db);
      
      // CREATE PRE-CHECKOUT INTENT (Fixes C-01 and C-03 by never trusting Stripe metadata)
      const intentId = `chk_intent_${Date.now()}_${Math.random().toString(36).substring(7)}`;
      const sanitizedDisputePhotoUrls =
        authoritativeResult.metadata?.type === "mediation_stake" && Array.isArray(req.body?.disputePhotoUrls)
          ? req.body.disputePhotoUrls
              .filter((u: any) => typeof u === "string" && /^https?:\/\//i.test(u))
              .slice(0, 8)
          : [];
      if (db) {
         await db.collection("payment_intents").doc(intentId).set({
            intentId,
            userId,
            createdAt: admin.firestore.FieldValue.serverTimestamp(),
            metadata: authoritativeResult.metadata,
            mode: authoritativeResult.mode,
            amount: authoritativeResult.authoritativeAmountPence || 0,
            ...(sanitizedDisputePhotoUrls.length > 0 ? { disputePhotoUrls: sanitizedDisputePhotoUrls } : {}),
            status: "pending"
         });
      }

      let stripe;
      try {
        stripe = getStripe();
      } catch (e) {
        if (process.env.NODE_ENV === 'production' || process.env.ALLOW_MOCK_PAYMENTS !== 'true') {
          console.error("Stripe is not configured in production/live environment. Refusing mock checkout bypass.");
          return res.status(503).json({ error: "Payment processing is currently unavailable: Stripe gateway is unconfigured." });
        }
        console.warn("Stripe is not configured. Mocking successful checkout flow for development testing.");
        
        // Authoritative Mock Fulfillment for local dev/testing
        if (db) {
          const meta = authoritativeResult.metadata;
          if (meta.isVideoPro === 'true' || meta.type === 'video_pro_subscription') {
            await db.collection("users").doc(userId).set({
              hasVerifiedVideoProSubscription: true,
              videoProSubscriptionStatus: "active",
              videoProCancelAtPeriodEnd: false,
              videoProSubscribedAt: new Date().toISOString(),
              videoProSubscriptionId: "mock_sub_vpro_" + Math.random().toString(36).substring(7),
              videoProCurrentPeriodEnd: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString(),
              updatedAt: admin.firestore.FieldValue.serverTimestamp()
            }, { merge: true });
          } else if (meta.isExclusiveAddon === 'true' || meta.type === 'exclusive_leads') {
            await db.collection("users").doc(userId).set({
              hasExclusiveAddon: true,
              isExclusiveActive: true,
              exclusiveSubscriptionStatus: "active",
              exclusiveCancelAtPeriodEnd: false,
              exclusiveSubscribedAt: new Date().toISOString(),
              exclusiveSubscriptionId: "mock_sub_excl_" + Math.random().toString(36).substring(7),
              updatedAt: admin.firestore.FieldValue.serverTimestamp()
            }, { merge: true });
          } else if (meta.type === 'appointments' || meta.subscriptionType === 'appointments') {
            const existingSnap = await db.collection("users").doc(userId).get();
            const existingApptSettings = existingSnap.exists ? (existingSnap.data()?.appointmentSettings || {}) : {};
            const nextApptSettings = { ...existingApptSettings, enabled: true };
            await db.collection("users").doc(userId).set({
              hasAppointmentsAddon: true,
              appointmentsSubscriptionStatus: "active",
              appointmentsCancelAtPeriodEnd: false,
              appointmentsSubscribedAt: new Date().toISOString(),
              appointmentsSubscriptionId: "mock_sub_appt_" + Math.random().toString(36).substring(7),
              appointmentsCurrentPeriodEnd: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString(),
              appointmentSettings: nextApptSettings,
              updatedAt: admin.firestore.FieldValue.serverTimestamp()
            }, { merge: true });
            const pubRef = db.collection("public_profiles").doc(userId);
            const pubSnap = await pubRef.get();
            if (pubSnap.exists) {
              await pubRef.update({
                appointmentSettings: nextApptSettings,
                updatedAt: admin.firestore.FieldValue.serverTimestamp(),
              });
            }
          } else if (meta.type === 'site_visit_subscription' || meta.subscriptionType === 'site_visit') {
            const existingSnap = await db.collection("users").doc(userId).get();
            const existingData = existingSnap.exists ? (existingSnap.data() || {}) : {};
            const resolvedPlanKey = resolveSiteVisitPlanKeyFromPriceId(meta.siteVisitPlan) || "solo";
            const planSpec = SITE_VISIT_PLAN_SPECS[resolvedPlanKey];
            const companySettings = normalizeSiteVisitCompanySettings(existingData.siteVisitCompanySettings, existingData);
            await db.collection("users").doc(userId).set({
              hasSiteVisitAddon: true,
              siteVisitPlan: resolvedPlanKey,
              siteVisitStatus: "active",
              siteVisitIncludedViaPlatinum: false,
              siteVisitCancelAtPeriodEnd: false,
              siteVisitAppliedDiscountPct: Math.max(0, Math.min(100, Number(meta.appliedDiscountPct || 0))),
              siteVisitInvoiceLimit: planSpec.monthlyInvoiceLimit,
              siteVisitSeatLimit: planSpec.seatLimit,
              siteVisitInvoicesCreatedThisPeriod: 0,
              siteVisitSubscribedAt: new Date().toISOString(),
              siteVisitSubscriptionId: "mock_sub_sv_" + Math.random().toString(36).substring(7),
              siteVisitCurrentPeriodEnd: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString(),
              siteVisitCompanySettings: companySettings,
              updatedAt: admin.firestore.FieldValue.serverTimestamp(),
            }, { merge: true });
          } else if (meta.type === 'bookkeeping_subscription' || meta.subscriptionType === 'bookkeeping') {
            await db.collection("users").doc(userId).set({
              hasBookkeepingAddon: true,
              bookkeepingSubscriptionStatus: "active",
              bookkeepingCancelAtPeriodEnd: false,
              bookkeepingPricePence: Number(authoritativeResult.authoritativeAmountPence || 999),
              bookkeepingSubscribedAt: new Date().toISOString(),
              bookkeepingStripeSubscriptionId: "mock_sub_bk_" + Math.random().toString(36).substring(7),
              bookkeepingCurrentPeriodEnd: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString(),
              updatedAt: admin.firestore.FieldValue.serverTimestamp(),
            }, { merge: true });
          } else if (meta.subscriptionType === 'gotham_saas' || meta.type === 'gotham_saas') {
            const mockGothamSubscriptionId = "mock_sub_gotham_" + Math.random().toString(36).substring(7);
            const mockGothamPeriodEnd = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString();
            await db.collection("users").doc(userId).set({
              tierId: meta.gothamTierName || "Gotham Enterprise",
              tier: "gotham",
              subscriptionType: "gotham_saas",
              isGothamSubscriber: true,
              gothamSubscriptionId: mockGothamSubscriptionId,
              gothamSubscriptionStatus: "active",
              gothamDoorsCount: Number(meta.gothamDoorsCount) || 100,
              gothamTierName: meta.gothamTierName || "Gotham Enterprise",
              gothamBillingCycle: meta.gothamBillingCycle || "monthly",
              gothamCancelAtPeriodEnd: false,
              gothamCurrentPeriodEnd: mockGothamPeriodEnd,
              updatedAt: admin.firestore.FieldValue.serverTimestamp()
            }, { merge: true });
          } else if (meta.subscriptionType === 'driver_bookkeeping' || meta.type === 'driver_bookkeeping') {
            const mockBkSubId = "mock_sub_driver_bk_" + Math.random().toString(36).substring(7);
            const mockBkPeriodEnd = new Date(Date.now() + 365 * 24 * 60 * 60 * 1000).toISOString();
            await db.collection("users").doc(userId).set({
              hasDriverBookkeepingAddon: true,
              driverBookkeepingSubscriptionId: mockBkSubId,
              driverBookkeepingSubscriptionStatus: "active",
              driverBookkeepingCancelAtPeriodEnd: false,
              driverBookkeepingSubscribedAt: new Date().toISOString(),
              driverBookkeepingCurrentPeriodEnd: mockBkPeriodEnd,
              updatedAt: admin.firestore.FieldValue.serverTimestamp()
            }, { merge: true });
          } else if (meta.subscriptionType === 'driver_gold' || meta.type === 'driver_gold') {
            const mockDriverSubscriptionId = "mock_sub_gold_driver_" + Math.random().toString(36).substring(7);
            const mockDriverPeriodEnd = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString();
            const liveRidesCfg = await loadRidesFareConfig(db).catch(() => DEFAULT_RIDES_FARE_CONFIG);
            await db.collection("users").doc(userId).set({
              tierId: "Gold Driver",
              tier: "gold",
              driverTier: "gold",
              subscriptionType: "driver_gold",
              isGoldDriver: true,
              driverSubscriptionId: mockDriverSubscriptionId,
              driverSubscriptionStatus: "active",
              commissionRate: liveRidesCfg.goldCommissionRate,
              destinationFilters: 4,
              advanceBookingDays: 14,
              priorityDispatch: 50,
              driverCancelAtPeriodEnd: false,
              driverCurrentPeriodEnd: mockDriverPeriodEnd,
              updatedAt: admin.firestore.FieldValue.serverTimestamp()
            }, { merge: true });
          } else if (authoritativeResult.mode === 'subscription' && (meta.subscriptionType === 'landlord' || meta.tier === 'landlord')) {
            const mockLandlordSubscriptionId = "mock_sub_landlord_" + Math.random().toString(36).substring(7);
            const mockLandlordPeriodEnd = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000);
            await db.collection("users").doc(userId).set({
              ...buildLandlordCheckoutFulfillmentPatch(
                mockLandlordSubscriptionId,
                { status: "active", cancel_at_period_end: false, current_period_end: Math.floor(mockLandlordPeriodEnd.getTime() / 1000) }
              ),
              updatedAt: admin.firestore.FieldValue.serverTimestamp()
            }, { merge: true });
          } else if (authoritativeResult.mode === 'subscription') {
            const canonicalTier = meta.tier || 'pro';
            await db.collection("users").doc(userId).set({
              tierId: meta.tierName || "Pro",
              tier: canonicalTier,
              subscriptionType: canonicalTier !== 'payg' ? 'tier' : 'standard',
              isPro: canonicalTier !== 'payg',
              isProInvoiceSubscriber: canonicalTier !== 'payg',
              subscriptionStatus: "active",
              cancelAtPeriodEnd: false,
              subscriptionId: "mock_sub_" + Math.random().toString(36).substring(7),
              currentPeriodEnd: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString(),
              updatedAt: admin.firestore.FieldValue.serverTimestamp()
            }, { merge: true });
          } else if (authoritativeResult.mode === 'payment') {
            if (meta.type === 'ad_wallet_topup' || meta.type === 'banner_ad') {
              const topupAmount = meta.type === 'banner_ad'
                ? Number(meta.totalPence || 0) / 100
                : (Number(meta.topupAmount) || 0);
              if (topupAmount > 0) {
                await db.collection("users").doc(userId).set({
                  adWalletBalance: admin.firestore.FieldValue.increment(topupAmount),
                  updatedAt: admin.firestore.FieldValue.serverTimestamp()
                }, { merge: true });
              }
            } else if (meta.type === 'milestone_funding' && meta.jobId && meta.quoteId && meta.milestoneId) {
              const { jobId, quoteId, milestoneId } = meta;
              const quoteRef = db.collection("jobs").doc(jobId).collection("quotes").doc(quoteId);
              const quoteDoc = await quoteRef.get();
              if (quoteDoc.exists) {
                const quoteData = quoteDoc.data();
                const milestones = quoteData?.milestones || [];
                const platformFeePence = meta.platformFeePence !== undefined ? Number(meta.platformFeePence) : undefined;
                const netPayoutPence = meta.netPayoutPence !== undefined ? Number(meta.netPayoutPence) : undefined;
                const appliedCommissionRate = meta.appliedCommissionRate !== undefined ? Number(meta.appliedCommissionRate) : undefined;
                const commissionCapGbp = meta.commissionCapGbp !== undefined ? Number(meta.commissionCapGbp) : undefined;
                const updatedMilestones = milestones.map((m: any) => {
                  if (m.id === milestoneId) {
                    return {
                      ...m,
                      status: 'funded',
                      fundedAt: new Date().toISOString(),
                      stripePaymentIntentId: intentId,
                      isDestinationCharge: Boolean(authoritativeResult.paymentIntentData),
                      ...(platformFeePence !== undefined && Number.isFinite(platformFeePence) ? { platformFeePence } : {}),
                      ...(netPayoutPence !== undefined && Number.isFinite(netPayoutPence) ? { netPayoutPence } : {}),
                      ...(appliedCommissionRate !== undefined && Number.isFinite(appliedCommissionRate) ? { appliedCommissionRate } : {}),
                      ...(commissionCapGbp !== undefined && Number.isFinite(commissionCapGbp) ? { commissionCapGbp } : {}),
                    };
                  }
                  return m;
                });
                await quoteRef.update({ milestones: updatedMilestones });
                const allMilestonesFunded =
                  updatedMilestones.length > 0 &&
                  updatedMilestones.every((m: any) => ["funded", "submitted", "approved", "released"].includes(String(m.status || "").toLowerCase()));
                await db.collection("jobs").doc(jobId).update({
                  paymentStatus: allMilestonesFunded ? "funded" : "partially_funded",
                  updatedAt: new Date().toISOString(),
                });

                // Record to immutable payment ledger with exact authoritative commission from pricingCatalog
                await PaymentLedgerEngine.recordEscrowFunding(db, {
                  jobId,
                  milestoneId,
                  paymentIntentId: intentId,
                  idempotencyKey: `mock_fund_${jobId}_${milestoneId}`,
                  customerId: userId,
                  traderId: meta.traderId || quoteData?.tradespersonId || "trader",
                  verifiedAmount: authoritativeResult.authoritativeAmountPence,
                  currency: "gbp",
                  ...(platformFeePence !== undefined && Number.isFinite(platformFeePence) ? { platformFeePence } : {}),
                  ...(appliedCommissionRate !== undefined && Number.isFinite(appliedCommissionRate) ? { appliedCommissionRate } : {}),
                  ...(commissionCapGbp !== undefined && Number.isFinite(commissionCapGbp) ? { commissionCapGbp } : {}),
                });

                await db.collection("notifications").add({
                  userId: quoteData?.tradespersonId,
                  title: "Milestone Funded! 💰",
                  message: `Homeowner funded "${milestones.find((m: any) => m.id === milestoneId)?.title || 'Milestone'}". You can now start work!`,
                  type: "status",
                  link: `/job/${jobId}`,
                  read: false,
                  createdAt: admin.firestore.FieldValue.serverTimestamp()
                });
              }
            } else if (meta.type === 'mediation_stake' && meta.jobId) {
              const isPropertyDamageFlag = String(meta.isPropertyDamage || "").toLowerCase() === "true";
              await db.collection("jobs").doc(meta.jobId).update({
                status: "disputed",
                mediationStakePaid: true,
                "dispute.status": "pending_arbitration",
                "dispute.reason": meta.disputeReason || "Unspecified",
                "dispute.technicalFaultReport": meta.technicalFaultReport || "Unspecified",
                "dispute.isPropertyDamage": isPropertyDamageFlag,
                "dispute.raisedBy": userId,
                "dispute.createdAt": admin.firestore.FieldValue.serverTimestamp(),
                "dispute.mediationStakePaid": true,
                ...(sanitizedDisputePhotoUrls.length > 0 ? { "dispute.photos": sanitizedDisputePhotoUrls } : {}),
                disputeReason: meta.disputeReason || "Unspecified",
                technicalFaultReport: meta.technicalFaultReport || "Unspecified",
                disputedAt: admin.firestore.FieldValue.serverTimestamp()
              });
              try {
                const pubCardSnap = await db.collection("public_job_cards").doc(meta.jobId).get();
                if (pubCardSnap.exists) {
                  await db.collection("public_job_cards").doc(meta.jobId).update({
                    status: "disputed",
                    updatedAt: new Date().toISOString(),
                  });
                }
              } catch { /* non-blocking public card sync */ }
            } else if (meta.jobId && meta.type === 'boost') {
              const livePlatformCfg = await getCachedConfig("global").catch(() => null);
              const boostDurationHours = resolveEmergencyBoostDurationHours(livePlatformCfg);
              const boostMaxRecipients = resolveEmergencyBoostMaxRecipients(livePlatformCfg);
              const boostExtraRadiusMiles = resolveEmergencyBoostExtraRadiusMiles(livePlatformCfg);
              const isIM = meta.tier === 'instant_match';
              const boostExpiresAt = isIM
                ? null
                : new Date(Date.now() + boostDurationHours * 60 * 60 * 1000).toISOString();
              const resolvedBoostTier = isIM ? 'instant_match' : 'emergency_boost';
              const nowIso = new Date().toISOString();
              const currentMonthKey = getUtcMonthKey();
              const jobRef = db.collection("jobs").doc(meta.jobId);
              const existingJobSnap = await jobRef.get();
              const existingJobData = existingJobSnap.exists ? (existingJobSnap.data() || {}) : {};
              const wasDraftAwaitingBoost =
                String(existingJobData.status || "").toLowerCase() === "draft" &&
                existingJobData.awaitingBoostPayment === true;
              const shouldCreditFreeEmergencySlot = Boolean(
                existingJobData.emergencyFreeSlotConsumed === true &&
                  existingJobData.freeEmergencySlotCredited !== true &&
                  existingJobData.emergencyFreeSlotMonthKey === currentMonthKey
              );

              const boostPatch: Record<string, any> = {
                isBoosted: !isIM,
                boostTier: resolvedBoostTier,
                boostExpiresAt,
                postedDate: admin.firestore.FieldValue.serverTimestamp(),
                isInstantMatch: isIM,
                isEmergencyBoost: !isIM,
                retryCount: 0,
                fifteenMinUpgradeNotifiedAt: null,
                updatedAt: nowIso,
                ...(wasDraftAwaitingBoost
                  ? {
                      status: "open",
                      awaitingBoostPayment: false,
                      pendingBoostTier: null,
                      boostActivatedAt: nowIso,
                    }
                  : {}),
                ...(shouldCreditFreeEmergencySlot ? { freeEmergencySlotCredited: true } : {}),
              };
              await jobRef.set(boostPatch, { merge: true });

              if (shouldCreditFreeEmergencySlot) {
                const quotaRef = db
                  .collection(EMERGENCY_QUOTA_COLLECTION)
                  .doc(getEmergencyQuotaDocId(userId, currentMonthKey));
                const quotaSnap = await quotaRef.get();
                const prevCount = quotaSnap.exists ? Number(quotaSnap.data()?.count || 0) : 0;
                await quotaRef.set(
                  {
                    uid: userId,
                    monthKey: currentMonthKey,
                    count: Math.max(0, prevCount - 1),
                    lastCreditedJobId: meta.jobId,
                    updatedAt: nowIso,
                  },
                  { merge: true }
                );
              }

              const mergedJobData = { ...existingJobData, ...boostPatch };
              const isPrivateDirectJob = Boolean(
                mergedJobData.isDirectJob === true ||
                  mergedJobData.visibility === "private" ||
                  mergedJobData.visibility === "direct"
              );

              if (!isPrivateDirectJob) {
                try {
                  if (wasDraftAwaitingBoost) {
                    await db
                      .collection("public_job_cards")
                      .doc(meta.jobId)
                      .set(sanitizeJobToPublicCard(meta.jobId, mergedJobData), { merge: true });
                  } else {
                    await db.collection("public_job_cards").doc(meta.jobId).set({
                      isBoosted: !isIM,
                      boostTier: resolvedBoostTier,
                      boostExpiresAt,
                      isEmergencyBoost: !isIM,
                      isInstantMatch: isIM,
                      isEmergency: Boolean(
                        mergedJobData.isEmergency === true ||
                          String(mergedJobData.urgency || "").toLowerCase() === "emergency"
                      ),
                      updatedAt: nowIso
                    }, { merge: true });
                  }
                } catch (pubErr) {
                  console.warn("Could not sync public_job_cards for mock boost:", pubErr);
                }
              }

              if (isIM) {
                const imLimits = resolveInstantMatchDispatchLimits(livePlatformCfg);
                const dynamicImPricePence = Math.round(resolveInstantMatchPriceGbp(livePlatformCfg) * 100);
                const matchRef = db.collection("instant_matches").doc();
                await matchRef.set({
                  id: matchRef.id,
                  jobId: meta.jobId,
                  customerId: userId,
                  chargeAmountPence: dynamicImPricePence,
                  chargeTier: "instant_match",
                  feeWaived: false,
                  status: "searching",
                  currentAttempt: 0,
                  maxAttempts: imLimits.maxAttempts,
                  attemptIntervalSeconds: imLimits.attemptIntervalSeconds,
                  createdAt: admin.firestore.FieldValue.serverTimestamp(),
                  searchingAt: admin.firestore.FieldValue.serverTimestamp()
                });
                await jobRef.set({
                  instantMatchId: matchRef.id,
                  instantMatchStatus: "searching",
                  isInstantMatch: true
                }, { merge: true });
              } else {
                const messagingClient = getFirebaseMessagingClient();
                void distributeJobLeadsAuthoritative({
                  db,
                  jobId: meta.jobId,
                  jobData: mergedJobData,
                  callerUid: userId,
                  maxRecipients: boostMaxRecipients,
                  extraRadiusMiles: boostExtraRadiusMiles,
                  wave: 1,
                  forceRedistribute: true,
                  isPaidBoost: true,
                  onSmsEnqueued: () => processSmsQueue(),
                  dispatchFcmPush: (payload) => dispatchAuthoritativeFcmPush(db!, messagingClient, payload),
                }).catch(() => {});
              }
            }
          }
        }
        return res.json({ url: finalSuccessUrl.replace("{CHECKOUT_SESSION_ID}", "mock_session_success") });
      }

      // Real Stripe Flow (AT-PAY-24: transactional customerId reservation)
      let customerId: string | undefined;
      if (userId && db) {
        customerId = await ensureStripeCustomerIdForUser({ db, stripe, userId });
      }

      // Guard against accidental duplicate active subscriptions & support seamless in-place Trader Tier upgrades
      if (authoritativeResult.mode === "subscription" && userId && db) {
        const userSnap = await db.collection("users").doc(userId).get();
        const userData = userSnap.exists ? (userSnap.data() || {}) : {};
        const meta = authoritativeResult.metadata || {};
        const activeStatuses = new Set(["active", "trialing"]);

        if (meta.subscriptionType === "tier" && userData.subscriptionType !== "landlord") {
          const existingSubId = typeof userData.subscriptionId === "string" ? userData.subscriptionId.trim() : "";
          if (existingSubId && existingSubId.startsWith("sub_")) {
            try {
              const liveSub = await stripe.subscriptions.retrieve(existingSubId);
              const liveCustomer = typeof liveSub.customer === "string" ? liveSub.customer : liveSub.customer?.id;
              if ((!customerId || liveCustomer === customerId) && activeStatuses.has(String(liveSub.status || ""))) {
                const firstItem = liveSub.items?.data?.[0];
                const existingProductId = typeof firstItem?.price?.product === "string"
                  ? firstItem.price.product
                  : firstItem?.price?.product?.id;
                if (firstItem?.id && existingProductId) {
                  const updatedSub = await stripe.subscriptions.update(existingSubId, {
                    items: [{
                      id: firstItem.id,
                      price_data: {
                        currency: "gbp",
                        product: existingProductId,
                        unit_amount: authoritativeResult.authoritativeAmountPence,
                        recurring: { interval: "month" },
                      },
                    }],
                    cancel_at_period_end: false,
                    proration_behavior: "create_prorations",
                    metadata: {
                      tier: meta.tier || "pro",
                      tierName: meta.tierName || "Silver Pro Subscription",
                      userId,
                    },
                  });
                  const canonicalTier = meta.tier || "pro";
                  const tierName = meta.tierName || "Silver Pro Subscription";
                  const periodEndIso = updatedSub.current_period_end
                    ? new Date(updatedSub.current_period_end * 1000).toISOString()
                    : undefined;
                  await db.collection("users").doc(userId).update({
                    tier: canonicalTier,
                    tierId: tierName,
                    subscriptionStatus: updatedSub.status || "active",
                    subscriptionType: "tier",
                    isPro: true,
                    isProInvoiceSubscriber: true,
                    cancelAtPeriodEnd: false,
                    ...(periodEndIso ? { currentPeriodEnd: periodEndIso } : {}),
                    updatedAt: admin.firestore.FieldValue.serverTimestamp(),
                  });
                  try {
                    const pubRef = db.collection("public_profiles").doc(userId);
                    const pubSnap = await pubRef.get();
                    if (pubSnap.exists) {
                      await pubRef.update({
                        tier: canonicalTier,
                        tierId: tierName,
                        updatedAt: admin.firestore.FieldValue.serverTimestamp(),
                      });
                    }
                  } catch { /* non-fatal public profile sync */ }
                  await db.collection("payment_intents").doc(intentId).update({
                    status: "completed",
                    upgradedInPlace: true,
                    subscriptionId: updatedSub.id,
                    completedAt: admin.firestore.FieldValue.serverTimestamp(),
                  });
                  return res.json({
                    upgraded: true,
                    tier: canonicalTier,
                    tierName,
                    subscriptionId: updatedSub.id,
                    currentPeriodEnd: periodEndIso,
                    message: `Successfully switched to ${tierName} on your existing Stripe subscription with automatic proration.`,
                  });
                }
              }
            } catch (subErr: any) {
              // If the old subscription no longer exists in Stripe (404), fall through to fresh Checkout
              if (Number(subErr?.statusCode) !== 404 && subErr?.code !== "resource_missing") {
                throw subErr;
              }
            }
          }
        } else {
          // Prevent duplicate active subscriptions for single-instance add-ons & plans
          const duplicateChecks: Array<{ match: boolean; label: string; subId?: string; status?: string }> = [
            {
              match: meta.subscriptionType === "landlord" || meta.tier === "landlord",
              label: "Landlord Pro",
              subId: userData.landlordSubscriptionId || (userData.subscriptionType === "landlord" ? userData.subscriptionId : undefined),
              status: userData.homeownerSubscriptionStatus,
            },
            {
              match: meta.isExclusiveAddon === "true" || meta.type === "exclusive_leads",
              label: "Priority Exclusive Leads",
              subId: userData.exclusiveSubscriptionId,
              status: userData.exclusiveSubscriptionStatus || (userData.hasExclusiveAddon ? "active" : undefined),
            },
            {
              match: meta.isVideoPro === "true" || meta.type === "video_pro_subscription",
              label: "Verified Video Pro",
              subId: userData.videoProSubscriptionId,
              status: userData.videoProSubscriptionStatus || (userData.hasVerifiedVideoProSubscription ? "active" : undefined),
            },
            {
              match: meta.type === "appointments" || meta.subscriptionType === "appointments",
              label: "Automated Appointments",
              subId: userData.appointmentsSubscriptionId,
              status: userData.appointmentsSubscriptionStatus || (userData.hasAppointmentsAddon ? "active" : undefined),
            },
            {
              match:
                (meta.type === "site_visit_subscription" || meta.subscriptionType === "site_visit") &&
                userData.siteVisitPlan === meta.siteVisitPlan,
              label: "Site Visit to Invoice",
              subId: userData.siteVisitSubscriptionId,
              status: userData.siteVisitStatus || (userData.hasSiteVisitAddon ? "active" : undefined),
            },
            {
              match: meta.type === "bookkeeping_subscription" || meta.subscriptionType === "bookkeeping",
              label: "AnyTrader Bookkeeping Add-On",
              subId: userData.bookkeepingStripeSubscriptionId,
              status: userData.bookkeepingSubscriptionStatus || (userData.hasBookkeepingAddon ? "active" : undefined),
            },
            {
              match: meta.type === "gotham_saas" || meta.subscriptionType === "gotham_saas",
              label: "Gotham B2B SaaS",
              subId: userData.gothamSubscriptionId,
              status: userData.gothamSubscriptionStatus || (userData.isGothamSubscriber ? "active" : undefined),
            },
          ];
          for (const check of duplicateChecks) {
            if (check.match && check.subId && activeStatuses.has(String(check.status || "").toLowerCase())) {
              throw new ConflictError(`You already have an active ${check.label} subscription. Manage or resume it in Billing.`);
            }
          }
        }
      }

      const sessionOptions: any = {
        mode: authoritativeResult.mode as any,
        payment_method_types: ['card'],
        line_items: [authoritativeResult.lineItem],
        success_url: finalSuccessUrl,
        cancel_url: finalCancelUrl,
        client_reference_id: userId,
        // C-03: Pass ONLY the intent ID to Stripe. Do not expose or trust free-form metadata.
        metadata: { intentId },
      };

      // Direct Stripe Connect destination charge for client funds:
      // Platform never holds client money; only platform fee goes to platform account
      if (authoritativeResult.paymentIntentData) {
        sessionOptions.payment_intent_data = authoritativeResult.paymentIntentData;
      }

      if (customerId) {
        sessionOptions.customer = customerId;
        if (authoritativeResult.mode === 'payment') {
          sessionOptions.saved_payment_method_options = {
            payment_method_save: "enabled",
          };
        }
      }

      const session = await stripe.checkout.sessions.create(sessionOptions);
      if (!db) throw new Error("Checkout intent database binding is unavailable.");
      const sessionPaymentIntentId = typeof session.payment_intent === "string"
        ? session.payment_intent
        : typeof (session.payment_intent as any)?.id === "string"
          ? (session.payment_intent as any).id
          : null;
      await db.collection("payment_intents").doc(intentId).update({
        checkoutSessionId: session.id,
        currency: String(session.currency || "gbp").toLowerCase(),
        paymentIntentId: sessionPaymentIntentId,
        status: "session_created",
        sessionCreatedAt: admin.firestore.FieldValue.serverTimestamp()
      });

      res.json({ url: session.url });
    } catch (error: any) {
      console.error("Stripe Checkout Error:", error);
      sendHttpError(res, error, req);
    }
  });

  // Stripe Setup Session (Save Card)
  app.post("/api/create-setup-session", requireAuth, paymentLimiter, paymentAttemptAbuseLimiter, async (req, res) => {
    try {
      const authUid = (req as any).user.uid;
      const { successUrl, cancelUrl } = req.body;
      const userId = authUid; // Derive strictly from verified token
      const appUrl = getAuthoritativeAppUrl();

      const finalSuccessUrl = sanitizeRedirectUrl(successUrl, appUrl, `/profile?setup=success`);
      const finalCancelUrl = sanitizeRedirectUrl(cancelUrl, appUrl, `/profile`);

      let stripe;
      try {
        stripe = getStripe();
      } catch (e) {
        if (process.env.NODE_ENV === 'production' || process.env.ALLOW_MOCK_PAYMENTS !== 'true') {
          console.error("Stripe is not configured in production/live environment. Refusing mock setup bypass.");
          return res.status(503).json({ error: "Card setup is currently unavailable: Stripe gateway is unconfigured." });
        }
        console.warn("Stripe is not configured. Mocking successful setup flow for development testing.");
        return res.json({ url: finalSuccessUrl });
      }

      if (!db) {
        return res.status(503).json({ error: "Database service unavailable" });
      }

      const customerId = await ensureStripeCustomerIdForUser({ db, stripe, userId });

      if (!customerId) {
        return res.status(400).json({ error: "Could not identify or create Stripe customer." });
      }

      const session = await stripe.checkout.sessions.create({
        mode: 'setup',
        payment_method_types: ['card'],
        customer: customerId,
        success_url: finalSuccessUrl,
        cancel_url: finalCancelUrl,
        client_reference_id: userId,
      });

      res.json({ url: session.url });
    } catch (error: any) {
      console.error("Stripe Setup Error:", error);
      return sendHttpError(res, error, req);
    }
  });

  // List Saved Cards (with real Stripe default_payment_method status)
  app.get("/api/payment-methods/:userId", requireAuth, async (req, res) => {
    try {
      const { userId } = req.params;
      if (!db) return res.json({ paymentMethods: [], defaultPaymentMethodId: null, mock: true });

      if ((req as any).user.uid !== userId) {
        return res.status(403).json({ error: "Forbidden: Not your payment methods" });
      }

      const userDoc = await db.collection("users").doc(userId).get();
      if (!userDoc.exists) return res.status(404).json({ error: "User not found" });

      const stripeCustomerId = userDoc.data()?.stripeCustomerId;
      if (!stripeCustomerId) return res.json({ paymentMethods: [], defaultPaymentMethodId: null });

      let stripe;
      try {
        stripe = getStripe();
      } catch (e) {
        return res.json({ paymentMethods: [], defaultPaymentMethodId: null, mock: true });
      }

      const { paymentMethods, defaultPaymentMethodId } = await listCustomerPaymentMethods({
        stripe,
        stripeCustomerId,
      });

      res.json({ paymentMethods, defaultPaymentMethodId });
    } catch (error: any) {
      const msg = String(error?.message || "");
      if (error?.code === 7 || msg.includes("PERMISSION_DENIED")) {
        console.warn("Fetch Payment Methods skipped: Firestore Admin SDK lacks IAM permissions on the configured project.");
        return res.json({ paymentMethods: [], defaultPaymentMethodId: null, permissionsUnavailable: true });
      }
      console.error("Fetch Payment Methods Error:", error);
      const status = error instanceof PaymentMethodRouteError ? error.statusCode : 500;
      res.status(status).json({ error: error.message || "Failed to fetch payment methods" });
    }
  });

  // Server-side Google Maps Platform Geocoding API (v4/v3 REST) + Places API (New) proxy
  // Replaces legacy client google.maps.Geocoder, preserves rooftop house numbers (street_number), and avoids CORS errors.
  // Docs: https://developers.google.com/maps/documentation/geocoding/requests-reverse-geocoding?utm_campaign=gmp_mcp_codeassist_v1_aistudio
  app.post("/api/maps/geocode", requireAuth, generalLimiter, async (req, res) => {
    try {
      const apiKey = String(
        process.env.VITE_GOOGLE_MAPS_API_KEY || process.env.GOOGLE_MAPS_API_KEY || ""
      ).trim();

      const normalizePlaceComponents = (raw: any[]): Array<{ long_name: string; short_name: string; types: string[] }> =>
        (Array.isArray(raw) ? raw : []).map((comp: any) => ({
          long_name: String(comp?.longText ?? comp?.long_name ?? ""),
          short_name: String(comp?.shortText ?? comp?.short_name ?? comp?.longText ?? ""),
          types: Array.isArray(comp?.types) ? comp.types.map((t: any) => String(t)) : [],
        }));

      const extractNormalizedLocation = (rawLoc: any): { lat: number; lng: number } | undefined => {
        const lat = Number(rawLoc?.latitude ?? rawLoc?.lat);
        const lng = Number(rawLoc?.longitude ?? rawLoc?.lng);
        if (Number.isFinite(lat) && Number.isFinite(lng)) {
          return { lat, lng };
        }
        return undefined;
      };

      const formatAddressWithHouseNumber = (
        rawFormatted: string,
        components: Array<{ long_name: string; short_name: string; types: string[] }>
      ): string => {
        let formatted = String(rawFormatted || "").trim();
        const stripped = formatted.replace(/,\s*(?:UK|United Kingdom)$/i, "").trim();
        if (stripped.length >= 6) {
          formatted = stripped;
        }

        const subpremise = components.find((c) => c.types.includes("subpremise"))?.long_name?.trim() || "";
        const streetNumber = components.find((c) => c.types.includes("street_number"))?.long_name?.trim() || "";
        const housePrefix =
          subpremise && streetNumber
            ? (subpremise.toLowerCase().includes(streetNumber.toLowerCase()) ? subpremise : `${subpremise}, ${streetNumber}`)
            : (streetNumber || subpremise);

        if (housePrefix) {
          const escaped = housePrefix.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
          if (!new RegExp(`(^|[,\\s])${escaped}\\b`, "i").test(formatted)) {
            formatted = formatted ? `${housePrefix} ${formatted}` : housePrefix;
          }
        }

        const postcode = components.find((c) => c.types.includes("postal_code"))?.long_name?.trim() || "";
        if (postcode && formatted && !formatted.toUpperCase().includes(postcode.toUpperCase())) {
          formatted = `${formatted}, ${postcode}`;
        }

        return formatted;
      };

      const scoreGeocodeCandidate = (
        candidate: {
          formatted_address: string;
          address_components: Array<{ long_name: string; short_name: string; types: string[] }>;
          types?: string[];
          granularity?: string;
        }
      ): number => {
        const types = Array.isArray(candidate.types) ? candidate.types : [];
        const compTypes = new Set(candidate.address_components.flatMap((c) => c.types));
        let score = 0;
        if (compTypes.has("street_number")) score += 100;
        if (compTypes.has("subpremise")) score += 30;
        if (compTypes.has("premise")) score += 25;
        if (compTypes.has("route")) score += 20;
        if (compTypes.has("postal_code")) score += 15;
        if (types.includes("street_address")) score += 40;
        if (types.includes("premise") || types.includes("subpremise")) score += 20;
        if (candidate.granularity === "ROOFTOP") score += 25;
        else if (candidate.granularity === "RANGE_INTERPOLATED") score += 15;
        if (types.length > 0 && types.every((t) => t === "plus_code")) score -= 80;
        if (/^[A-Z0-9]{4}\+[A-Z0-9]{2,3}\b/.test(candidate.formatted_address)) score -= 50;
        return score;
      };

      const pickBestReverseCandidate = <T extends {
        formatted_address: string;
        address_components: Array<{ long_name: string; short_name: string; types: string[] }>;
        place_id?: string;
        location?: { lat: number; lng: number } | null;
        types?: string[];
        granularity?: string;
      }>(candidates: T[]): T | null => {
        if (!candidates.length) return null;
        let best = candidates[0];
        let bestScore = scoreGeocodeCandidate(best);
        for (let i = 1; i < candidates.length; i++) {
          const s = scoreGeocodeCandidate(candidates[i]);
          if (s > bestScore) {
            best = candidates[i];
            bestScore = s;
          }
        }
        return best;
      };

      const reverseGeocodeViaGoogleV4 = async (lat: number, lng: number) => {
        if (!apiKey) return { quota: false, result: null as any };
        const url = new URL("https://geocode.googleapis.com/v4/geocode/location");
        url.searchParams.set("location.latitude", String(lat));
        url.searchParams.set("location.longitude", String(lng));
        url.searchParams.set("languageCode", "en");
        url.searchParams.set("regionCode", "GB");

        const upstreamRes = await fetch(url.toString(), {
          method: "GET",
          headers: {
            "Content-Type": "application/json",
            "X-Goog-Api-Key": apiKey,
            "X-Goog-FieldMask": "results.placeId,results.formattedAddress,results.addressComponents,results.types,results.granularity,results.location",
            "X-Goog-Maps-Solution-ID": "gmp_mcp_codeassist_v1_aistudio",
          },
        }).catch(() => null);

        if (!upstreamRes) return { quota: false, result: null as any };
        const payload: any = await upstreamRes.json().catch(() => null);
        if (upstreamRes.status === 429 || payload?.error?.status === "RESOURCE_EXHAUSTED") {
          return { quota: true, result: null as any };
        }
        if (!upstreamRes.ok || !Array.isArray(payload?.results) || payload.results.length === 0) {
          return { quota: false, result: null as any };
        }

        const normalized = payload.results
          .filter((r: any) => typeof r?.formattedAddress === "string" && r.formattedAddress.trim().length > 0)
          .map((r: any) => {
            const address_components = normalizePlaceComponents(r.addressComponents);
            return {
              formatted_address: formatAddressWithHouseNumber(r.formattedAddress, address_components),
              address_components,
              place_id: typeof r.placeId === "string" ? r.placeId : undefined,
              location: extractNormalizedLocation(r.location) || { lat, lng },
              types: Array.isArray(r.types) ? r.types.map((t: any) => String(t)) : [],
              granularity: typeof r.granularity === "string" ? r.granularity : undefined,
            };
          });

        const best = pickBestReverseCandidate(normalized);
        if (!best) return { quota: false, result: null as any };
        return {
          quota: false,
          result: {
            formatted_address: best.formatted_address,
            address_components: best.address_components,
            place_id: best.place_id,
            location: best.location,
          },
        };
      };

      const reverseGeocodeViaGoogleRestV3 = async (lat: number, lng: number) => {
        if (!apiKey) return { quota: false, result: null as any };
        const url = new URL("https://maps.googleapis.com/maps/api/geocode/json");
        url.searchParams.set("latlng", `${lat},${lng}`);
        url.searchParams.set("language", "en");
        url.searchParams.set("region", "gb");
        url.searchParams.set("key", apiKey);

        const upstreamRes = await fetch(url.toString(), {
          headers: {
            "X-Goog-Maps-Solution-ID": "gmp_mcp_codeassist_v1_aistudio",
          },
        }).catch(() => null);

        if (!upstreamRes) return { quota: false, result: null as any };
        const payload: any = await upstreamRes.json().catch(() => null);
        if (upstreamRes.status === 429 || payload?.status === "OVER_QUERY_LIMIT") {
          return { quota: true, result: null as any };
        }
        if (payload?.status !== "OK" || !Array.isArray(payload?.results) || payload.results.length === 0) {
          return { quota: false, result: null as any };
        }

        const normalized = payload.results
          .filter((r: any) => typeof r?.formatted_address === "string" && r.formatted_address.trim().length > 0)
          .map((r: any) => {
            const address_components = normalizePlaceComponents(r.address_components);
            return {
              formatted_address: formatAddressWithHouseNumber(r.formatted_address, address_components),
              address_components,
              place_id: typeof r.place_id === "string" ? r.place_id : undefined,
              location: extractNormalizedLocation(r.geometry?.location) || { lat, lng },
              types: Array.isArray(r.types) ? r.types.map((t: any) => String(t)) : [],
              granularity: typeof r.geometry?.location_type === "string" ? r.geometry.location_type : undefined,
            };
          });

        const best = pickBestReverseCandidate(normalized);
        if (!best) return { quota: false, result: null as any };
        return {
          quota: false,
          result: {
            formatted_address: best.formatted_address,
            address_components: best.address_components,
            place_id: best.place_id,
            location: best.location,
          },
        };
      };

      const lookupViaPlacesSearchText = async (textQuery: string) => {
        if (!apiKey) return { quota: false, result: null as any };
        const upstreamRes = await fetch("https://places.googleapis.com/v1/places:searchText", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "X-Goog-Api-Key": apiKey,
            "X-Goog-FieldMask": "places.id,places.formattedAddress,places.addressComponents,places.location",
            "X-Goog-Maps-Solution-ID": "gmp_mcp_codeassist_v1_aistudio",
          },
          body: JSON.stringify({
            textQuery,
            regionCode: "GB",
            maxResultCount: 1,
          }),
        });
        const payload: any = await upstreamRes.json().catch(() => null);
        if (upstreamRes.status === 429 || payload?.error?.status === "RESOURCE_EXHAUSTED") {
          return { quota: true, result: null as any };
        }
        if (!upstreamRes.ok) {
          return { quota: false, result: null as any };
        }
        const place = Array.isArray(payload?.places) ? payload.places[0] : null;
        if (!place) {
          return { quota: false, result: null as any };
        }
        const address_components = normalizePlaceComponents(place.addressComponents);
        return {
          quota: false,
          result: {
            formatted_address: formatAddressWithHouseNumber(String(place.formattedAddress || ""), address_components),
            address_components,
            place_id: typeof place.id === "string" ? place.id : undefined,
            location: extractNormalizedLocation(place.location),
          },
        };
      };

      const body = (req.body && typeof req.body === "object") ? req.body : {};

      // 1. Place ID lookup via Places API (New)
      if (typeof body.placeId === "string" && body.placeId.trim().length > 0 && body.placeId.trim().length <= 256) {
        if (!apiKey) {
          return res.status(503).json({
            status: "UNAVAILABLE",
            error: { message: "Google Maps API key is not configured." },
          });
        }
        const upstreamRes = await fetch(
          `https://places.googleapis.com/v1/places/${encodeURIComponent(body.placeId.trim())}`,
          {
            headers: {
              "X-Goog-Api-Key": apiKey,
              "X-Goog-FieldMask": "id,formattedAddress,addressComponents,location",
              "X-Goog-Maps-Solution-ID": "gmp_mcp_codeassist_v1_aistudio",
            },
          }
        );
        const payload: any = await upstreamRes.json().catch(() => null);
        if (upstreamRes.status === 429 || payload?.error?.status === "RESOURCE_EXHAUSTED") {
          return res.status(429).json({
            status: "OVER_QUERY_LIMIT",
            error: { status: "RESOURCE_EXHAUSTED", message: "Google Maps Platform quota reached." },
          });
        }
        if (!upstreamRes.ok || !payload?.formattedAddress) {
          return res.json({ status: "ZERO_RESULTS", result: null });
        }
        const address_components = normalizePlaceComponents(payload.addressComponents);
        return res.json({
          status: "OK",
          result: {
            formatted_address: formatAddressWithHouseNumber(String(payload.formattedAddress || ""), address_components),
            address_components,
            place_id: typeof payload.id === "string" ? payload.id : body.placeId.trim(),
            location: extractNormalizedLocation(payload.location),
          },
        });
      }

      // 2. Address text lookup via Places API (New), with Geocoding REST fallback
      if (typeof body.address === "string" && body.address.trim().length > 0 && body.address.trim().length <= 300) {
        if (!apiKey) {
          return res.status(503).json({
            status: "UNAVAILABLE",
            error: { message: "Google Maps API key is not configured." },
          });
        }
        const searchRes = await lookupViaPlacesSearchText(body.address.trim());
        if (searchRes.quota) {
          return res.status(429).json({
            status: "OVER_QUERY_LIMIT",
            error: { status: "RESOURCE_EXHAUSTED", message: "Google Maps Platform quota reached." },
          });
        }
        if (searchRes.result) {
          return res.json({ status: "OK", result: searchRes.result });
        }

        const geoUrl = new URL("https://maps.googleapis.com/maps/api/geocode/json");
        geoUrl.searchParams.set("address", body.address.trim());
        geoUrl.searchParams.set("region", "gb");
        geoUrl.searchParams.set("components", "country:GB");
        geoUrl.searchParams.set("key", apiKey);
        const geoRes = await fetch(geoUrl.toString()).catch(() => null);
        const geoPayload: any = geoRes ? await geoRes.json().catch(() => null) : null;
        if (geoRes?.status === 429 || geoPayload?.status === "OVER_QUERY_LIMIT") {
          return res.status(429).json({
            status: "OVER_QUERY_LIMIT",
            error: { status: "RESOURCE_EXHAUSTED", message: "Google Maps Platform quota reached." },
          });
        }
        const firstGeo = Array.isArray(geoPayload?.results) ? geoPayload.results[0] : null;
        if (geoPayload?.status === "OK" && firstGeo?.formatted_address) {
          const address_components = normalizePlaceComponents(firstGeo.address_components);
          return res.json({
            status: "OK",
            result: {
              formatted_address: formatAddressWithHouseNumber(firstGeo.formatted_address, address_components),
              address_components,
              place_id: typeof firstGeo.place_id === "string" ? firstGeo.place_id : undefined,
              location: extractNormalizedLocation(firstGeo.geometry?.location),
            },
          });
        }

        return res.json({ status: "ZERO_RESULTS", result: null });
      }

      // 3. Reverse geocode: Google Geocoding API v4 REST -> Geocoding API v3 REST -> Distance-ranked Places API (New) -> UK postcodes.io fallback
      if (
        typeof body.lat === "number" &&
        typeof body.lng === "number" &&
        Number.isFinite(body.lat) &&
        Number.isFinite(body.lng) &&
        body.lat >= -90 &&
        body.lat <= 90 &&
        body.lng >= -180 &&
        body.lng <= 180
      ) {
        // Primary: Google Maps Platform Geocoding API v4 REST (returns exact rooftop street_number)
        const v4Res = await reverseGeocodeViaGoogleV4(body.lat, body.lng);
        if (v4Res.quota) {
          return res.status(429).json({
            status: "OVER_QUERY_LIMIT",
            error: { status: "RESOURCE_EXHAUSTED", message: "Google Maps Platform quota reached." },
          });
        }
        if (v4Res.result?.formatted_address) {
          return res.json({ status: "OK", result: v4Res.result });
        }

        // Secondary: Google Maps Platform Geocoding REST API v3 (returns exact rooftop street_number)
        const v3Res = await reverseGeocodeViaGoogleRestV3(body.lat, body.lng);
        if (v3Res.quota) {
          return res.status(429).json({
            status: "OVER_QUERY_LIMIT",
            error: { status: "RESOURCE_EXHAUSTED", message: "Google Maps Platform quota reached." },
          });
        }
        if (v3Res.result?.formatted_address) {
          return res.json({ status: "OK", result: v3Res.result });
        }

        // Tertiary: Distance-ranked Places API (New) searchNearby within 60m (prefers any nearby premise with street_number)
        if (apiKey) {
          const nearbyRes = await fetch("https://places.googleapis.com/v1/places:searchNearby", {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              "X-Goog-Api-Key": apiKey,
              "X-Goog-FieldMask": "places.id,places.formattedAddress,places.addressComponents,places.location,places.types",
              "X-Goog-Maps-Solution-ID": "gmp_mcp_codeassist_v1_aistudio",
            },
            body: JSON.stringify({
              maxResultCount: 5,
              rankPreference: "DISTANCE",
              locationRestriction: {
                circle: {
                  center: { latitude: body.lat, longitude: body.lng },
                  radius: 60,
                },
              },
            }),
          }).catch(() => null);
          const nearbyJson: any = nearbyRes ? await nearbyRes.json().catch(() => null) : null;
          if (nearbyRes?.status === 429 || nearbyJson?.error?.status === "RESOURCE_EXHAUSTED") {
            return res.status(429).json({
              status: "OVER_QUERY_LIMIT",
              error: { status: "RESOURCE_EXHAUSTED", message: "Google Maps Platform quota reached." },
            });
          }
          const nearbyPlaces = Array.isArray(nearbyJson?.places) ? nearbyJson.places : [];
          const nearbyCandidates = nearbyPlaces
            .filter((p: any) => typeof p?.formattedAddress === "string" && p.formattedAddress.trim().length > 0)
            .map((p: any) => {
              const address_components = normalizePlaceComponents(p.addressComponents);
              return {
                formatted_address: formatAddressWithHouseNumber(String(p.formattedAddress), address_components),
                address_components,
                place_id: typeof p.id === "string" ? p.id : undefined,
                location: extractNormalizedLocation(p.location) || { lat: body.lat, lng: body.lng },
                types: Array.isArray(p.types) ? p.types.map((t: any) => String(t)) : [],
              };
            });
          const bestNearby = nearbyCandidates.find((c: any) =>
            c.address_components.some((comp: any) => comp.types.includes("street_number"))
          );
          if (bestNearby) {
            return res.json({
              status: "OK",
              result: {
                formatted_address: bestNearby.formatted_address,
                address_components: bestNearby.address_components,
                place_id: bestNearby.place_id,
                location: bestNearby.location,
              },
            });
          }
        }

        // Final UK fallback: postcodes.io + Places API (New) enrichment
        const pcRes = await fetch(
          `https://api.postcodes.io/postcodes?lon=${encodeURIComponent(String(body.lng))}&lat=${encodeURIComponent(String(body.lat))}&limit=1`
        ).catch(() => null);
        const pcJson: any = pcRes && pcRes.ok ? await pcRes.json().catch(() => null) : null;
        const nearest = Array.isArray(pcJson?.result) ? pcJson.result[0] : null;

        if (nearest?.postcode) {
          const postcode = String(nearest.postcode).trim();
          const city = String(nearest.admin_district || nearest.parliamentary_constituency || "").trim();
          const area = String(nearest.admin_ward || nearest.parish || "").trim();
          const country = String(nearest.country || "UK").trim();

          const enriched = await lookupViaPlacesSearchText(postcode).catch(() => ({ quota: false, result: null }));
          if (enriched.quota) {
            return res.status(429).json({
              status: "OVER_QUERY_LIMIT",
              error: { status: "RESOURCE_EXHAUSTED", message: "Google Maps Platform quota reached." },
            });
          }
          if (enriched.result?.formatted_address) {
            return res.json({
              status: "OK",
              result: {
                ...enriched.result,
                location: enriched.result.location || { lat: body.lat, lng: body.lng },
              },
            });
          }

          const parts = [area, city, postcode, country].filter(Boolean);
          const components: Array<{ long_name: string; short_name: string; types: string[] }> = [];
          if (city) components.push({ long_name: city, short_name: city, types: ["postal_town", "locality"] });
          if (area) components.push({ long_name: area, short_name: area, types: ["sublocality", "neighborhood"] });
          components.push({ long_name: postcode, short_name: postcode, types: ["postal_code"] });

          return res.json({
            status: "OK",
            result: {
              formatted_address: formatAddressWithHouseNumber(parts.join(", "), components),
              address_components: components,
              location: { lat: body.lat, lng: body.lng },
            },
          });
        }

        return res.json({ status: "ZERO_RESULTS", result: null });
      }

      return res.status(400).json({
        status: "INVALID_REQUEST",
        error: { message: "Provide valid lat/lng coordinates, placeId, or address." },
      });
    } catch (error: any) {
      console.error("Geocoding Proxy Error:", error?.message || error);
      return res.status(500).json({
        status: "ERROR",
        error: { message: "Error during address lookup. Please try again." },
      });
    }
  });

  // Google Maps Platform Routes API v2 (computeRoutes) proxy — replaces deprecated JS DirectionsService
  app.post("/api/maps/routes", requireAuth, generalLimiter, async (req, res) => {
    try {
      const apiKey = (process.env.GOOGLE_MAPS_API_KEY || process.env.VITE_GOOGLE_MAPS_API_KEY || "").trim();
      if (!apiKey) {
        return res.status(503).json({
          status: "UNCONFIGURED",
          error: { message: "Google Maps Platform API key is not configured." },
        });
      }

      const body = req.body || {};
      const parseCoord = (pt: any): { lat: number; lng: number } | null => {
        if (!pt || typeof pt !== "object") return null;
        const lat = Number(pt.lat);
        const lng = Number(pt.lng);
        if (!Number.isFinite(lat) || !Number.isFinite(lng) || lat < -90 || lat > 90 || lng < -180 || lng > 180) {
          return null;
        }
        return { lat, lng };
      };

      const origin = parseCoord(body.origin);
      const destination = parseCoord(body.destination);
      if (!origin || !destination) {
        return res.status(400).json({
          status: "INVALID_REQUEST",
          error: { message: "Valid origin and destination lat/lng coordinates are required." },
        });
      }

      const rawIntermediates = Array.isArray(body.intermediates) ? body.intermediates : [];
      const intermediates = rawIntermediates
        .slice(0, 25)
        .map(parseCoord)
        .filter((p): p is { lat: number; lng: number } => Boolean(p));

      const includeSteps = body.includeSteps === true;
      const fieldMask = includeSteps
        ? [
            "routes.duration",
            "routes.distanceMeters",
            "routes.polyline.encodedPolyline",
            "routes.legs.duration",
            "routes.legs.distanceMeters",
            "routes.legs.startLocation",
            "routes.legs.endLocation",
            "routes.legs.steps.distanceMeters",
            "routes.legs.steps.staticDuration",
            "routes.legs.steps.polyline.encodedPolyline",
            "routes.legs.steps.startLocation",
            "routes.legs.steps.endLocation",
            "routes.legs.steps.navigationInstruction",
          ].join(",")
        : "routes.duration,routes.distanceMeters,routes.polyline.encodedPolyline,routes.legs.duration,routes.legs.distanceMeters";

      const computeBody: Record<string, unknown> = {
        origin: { location: { latLng: { latitude: origin.lat, longitude: origin.lng } } },
        destination: { location: { latLng: { latitude: destination.lat, longitude: destination.lng } } },
        travelMode: "DRIVE",
        routingPreference: "TRAFFIC_AWARE",
        languageCode: "en-GB",
        units: "IMPERIAL",
      };

      if (intermediates.length > 0) {
        computeBody.intermediates = intermediates.map((pt) => ({
          location: { latLng: { latitude: pt.lat, longitude: pt.lng } },
        }));
      }

      const upstreamRes = await fetch("https://routes.googleapis.com/directions/v2:computeRoutes", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Goog-Api-Key": apiKey,
          "X-Goog-FieldMask": fieldMask,
          "X-Goog-Maps-Solution-ID": "gmp_mcp_codeassist_v1_aistudio",
        },
        body: JSON.stringify(computeBody),
      });

      const payload: any = await upstreamRes.json().catch(() => null);

      if (upstreamRes.status === 429 || payload?.error?.status === "RESOURCE_EXHAUSTED") {
        return res.status(429).json({
          status: "OVER_QUERY_LIMIT",
          error: {
            status: "RESOURCE_EXHAUSTED",
            message: payload?.error?.message || "Google Maps Platform quota reached.",
          },
        });
      }

      if (!upstreamRes.ok) {
        return res.status(upstreamRes.status).json({
          status: payload?.error?.status || "REQUEST_DENIED",
          error: {
            status: payload?.error?.status || "REQUEST_DENIED",
            message: payload?.error?.message || `Routes API failed (${upstreamRes.status})`,
          },
        });
      }

      const firstRoute = Array.isArray(payload?.routes) ? payload.routes[0] : null;
      if (!firstRoute) {
        return res.json({ status: "ZERO_RESULTS", route: null });
      }

      const parseDurationSeconds = (dur: unknown): number => {
        if (typeof dur === "number" && Number.isFinite(dur)) return Math.round(dur);
        if (typeof dur === "string") {
          const match = dur.match(/^(\d+(?:\.\d+)?)s$/i);
          if (match) return Math.round(Number(match[1]));
        }
        return 0;
      };

      const parseLatLngObj = (loc: any): { lat: number; lng: number } | undefined => {
        const ll = loc?.latLng;
        if (!ll) return undefined;
        const lat = Number(ll.latitude);
        const lng = Number(ll.longitude);
        if (!Number.isFinite(lat) || !Number.isFinite(lng)) return undefined;
        return { lat, lng };
      };

      const legs = Array.isArray(firstRoute.legs)
        ? firstRoute.legs.map((leg: any) => ({
            distanceMeters: Number(leg?.distanceMeters || 0),
            durationSeconds: parseDurationSeconds(leg?.duration),
            ...(includeSteps
              ? {
                  startLocation: parseLatLngObj(leg?.startLocation),
                  endLocation: parseLatLngObj(leg?.endLocation),
                  steps: Array.isArray(leg?.steps)
                    ? leg.steps.map((step: any) => ({
                        distanceMeters: Number(step?.distanceMeters || 0),
                        durationSeconds: parseDurationSeconds(step?.staticDuration),
                        encodedPolyline: String(step?.polyline?.encodedPolyline || ""),
                        startLocation: parseLatLngObj(step?.startLocation),
                        endLocation: parseLatLngObj(step?.endLocation),
                        instructions: String(step?.navigationInstruction?.instructions || ""),
                        maneuver: String(step?.navigationInstruction?.maneuver || ""),
                      }))
                    : [],
                }
              : {}),
          }))
        : [];

      const totalDistanceMeters =
        Number(firstRoute.distanceMeters || 0) ||
        legs.reduce((sum: number, l: any) => sum + (l.distanceMeters || 0), 0);
      const totalDurationSeconds =
        parseDurationSeconds(firstRoute.duration) ||
        legs.reduce((sum: number, l: any) => sum + (l.durationSeconds || 0), 0);

      return res.json({
        status: "OK",
        route: {
          distanceMeters: totalDistanceMeters,
          durationSeconds: totalDurationSeconds,
          encodedPolyline: String(firstRoute?.polyline?.encodedPolyline || ""),
          legs,
        },
      });
    } catch (error: any) {
      console.error("Routes Proxy Error:", error?.message || error);
      return res.status(500).json({
        status: "ERROR",
        error: { message: "Error calculating route. Please try again." },
      });
    }
  });

  // Google Maps Platform Places API (New) nearest-first autocomplete + local POI searchText enrichment
  app.post("/api/maps/places-suggest", requireAuth, generalLimiter, async (req, res) => {
    try {
      const apiKey = (process.env.GOOGLE_MAPS_API_KEY || process.env.VITE_GOOGLE_MAPS_API_KEY || "").trim();
      if (!apiKey) {
        return res.status(503).json({
          status: "UNCONFIGURED",
          suggestions: [],
          error: { message: "Google Maps Platform API key is not configured." },
        });
      }

      const body = req.body || {};
      const input = typeof body.input === "string" ? body.input.trim() : "";
      if (input.length < 2) {
        return res.json({ status: "OK", suggestions: [] });
      }

      const rawOrigin = body.origin;
      const hasValidOrigin =
        rawOrigin &&
        typeof rawOrigin.lat === "number" &&
        typeof rawOrigin.lng === "number" &&
        Number.isFinite(rawOrigin.lat) &&
        Number.isFinite(rawOrigin.lng) &&
        rawOrigin.lat >= -90 &&
        rawOrigin.lat <= 90 &&
        rawOrigin.lng >= -180 &&
        rawOrigin.lng <= 180;
      const origin = hasValidOrigin ? { lat: rawOrigin.lat, lng: rawOrigin.lng } : null;
      const radiusMeters = Math.min(Math.max(Number(body.radiusMeters) || 15000, 1000), 50000);

      const haversineMeters = (lat1: number, lng1: number, lat2: number, lng2: number): number => {
        const toRad = Math.PI / 180;
        const R = 6371000;
        const dLat = (lat2 - lat1) * toRad;
        const dLng = (lng2 - lng1) * toRad;
        const a =
          Math.sin(dLat / 2) * Math.sin(dLat / 2) +
          Math.cos(lat1 * toRad) * Math.cos(lat2 * toRad) * Math.sin(dLng / 2) * Math.sin(dLng / 2);
        return Math.round(R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a)));
      };

      const stripTrailingUk = (addr: string): string => {
        const cleaned = addr.replace(/,\s*(?:UK|United Kingdom)$/i, "").trim();
        return cleaned.length >= 4 ? cleaned : addr.trim();
      };

      const acBody: Record<string, unknown> = {
        input,
        includedRegionCodes: ["GB"],
        languageCode: "en-GB",
      };
      if (origin) {
        acBody.origin = { latitude: origin.lat, longitude: origin.lng };
        acBody.locationBias = {
          circle: {
            center: { latitude: origin.lat, longitude: origin.lng },
            radius: radiusMeters,
          },
        };
      }

      const forwardReferer =
        (typeof req.headers.referer === "string" && req.headers.referer.trim()) ||
        (typeof req.headers.origin === "string" && req.headers.origin.trim()) ||
        "";

      const acRes = await fetch("https://places.googleapis.com/v1/places:autocomplete", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Goog-Api-Key": apiKey,
          "X-Goog-FieldMask": "suggestions.placePrediction.placeId,suggestions.placePrediction.text.text,suggestions.placePrediction.distanceMeters",
          "X-Goog-Maps-Solution-ID": "gmp_mcp_codeassist_v1_aistudio",
          ...(forwardReferer ? { Referer: forwardReferer } : {}),
        },
        body: JSON.stringify(acBody),
        signal: AbortSignal.timeout(4000),
      }).catch(() => null);

      const acPayload: any = acRes ? await acRes.json().catch(() => null) : null;
      if (acRes?.status === 429 || acPayload?.error?.status === "RESOURCE_EXHAUSTED") {
        return res.status(429).json({
          status: "OVER_QUERY_LIMIT",
          suggestions: [],
          error: {
            status: "RESOURCE_EXHAUSTED",
            message: acPayload?.error?.message || "Google Maps Platform quota reached.",
          },
        });
      }

      if (!acRes || !acRes.ok) {
        const statusCode = acRes?.status || 502;
        return res.status(statusCode).json({
          status: statusCode === 403 ? "REQUEST_DENIED" : "ERROR",
          suggestions: [],
          error: {
            status: acPayload?.error?.status || "UPSTREAM_ERROR",
            message: acPayload?.error?.message || `Places autocomplete failed (${statusCode})`,
          },
        });
      }

      type NormalizedSuggestion = {
        label: string;
        placeId: string;
        distanceMeters?: number;
        lat?: number;
        lng?: number;
        source: "autocomplete" | "searchText";
      };

      const mergedById = new Map<string, NormalizedSuggestion>();
      const acList = Array.isArray(acPayload?.suggestions) ? acPayload.suggestions : [];
      for (const item of acList) {
        const pred = item?.placePrediction;
        const label = typeof pred?.text?.text === "string" ? stripTrailingUk(pred.text.text) : "";
        const placeId = typeof pred?.placeId === "string" ? pred.placeId : "";
        if (!label || !placeId) continue;
        const dist = typeof pred?.distanceMeters === "number" && Number.isFinite(pred.distanceMeters)
          ? Math.round(pred.distanceMeters)
          : undefined;
        mergedById.set(placeId, {
          label,
          placeId,
          distanceMeters: dist,
          source: "autocomplete",
        });
      }

      // If origin is known and autocomplete returned fewer than 3 nearby matches within 12 miles (~19.3 km),
      // enrich with distance-ranked Places API (New) searchText so semantic queries like "Train station",
      // "Hospital", or "Supermarket" surface the closest local places at the very top of the dropdown.
      const LOCAL_RADIUS_METERS = 19312;
      const nearbyAcCount = Array.from(mergedById.values()).filter(
        (s) => typeof s.distanceMeters === "number" && s.distanceMeters <= LOCAL_RADIUS_METERS
      ).length;

      if (origin && input.length >= 3 && nearbyAcCount < 3) {
        const stRes = await fetch("https://places.googleapis.com/v1/places:searchText", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "X-Goog-Api-Key": apiKey,
            "X-Goog-FieldMask": "places.id,places.displayName,places.formattedAddress,places.location",
            "X-Goog-Maps-Solution-ID": "gmp_mcp_codeassist_v1_aistudio",
            ...(forwardReferer ? { Referer: forwardReferer } : {}),
          },
          body: JSON.stringify({
            textQuery: input,
            regionCode: "GB",
            languageCode: "en-GB",
            rankPreference: "DISTANCE",
            maxResultCount: 6,
            locationBias: {
              circle: {
                center: { latitude: origin.lat, longitude: origin.lng },
                radius: radiusMeters,
              },
            },
          }),
          signal: AbortSignal.timeout(4000),
        }).catch(() => null);

        const stPayload: any = stRes ? await stRes.json().catch(() => null) : null;
        if (stRes?.status === 429 || stPayload?.error?.status === "RESOURCE_EXHAUSTED") {
          return res.status(429).json({
            status: "OVER_QUERY_LIMIT",
            suggestions: [],
            error: {
              status: "RESOURCE_EXHAUSTED",
              message: stPayload?.error?.message || "Google Maps Platform quota reached.",
            },
          });
        }

        const stPlaces = Array.isArray(stPayload?.places) ? stPayload.places : [];
        for (const p of stPlaces) {
          const placeId = typeof p?.id === "string" ? p.id : "";
          const displayName = typeof p?.displayName?.text === "string" ? p.displayName.text.trim() : "";
          const rawAddr = typeof p?.formattedAddress === "string" ? stripTrailingUk(p.formattedAddress) : "";
          if (!placeId || (!displayName && !rawAddr)) continue;

          let label = rawAddr;
          if (displayName && rawAddr) {
            label = rawAddr.toLowerCase().includes(displayName.toLowerCase())
              ? rawAddr
              : `${displayName}, ${rawAddr}`;
          } else if (displayName) {
            label = displayName;
          }

          const lat = typeof p?.location?.latitude === "number" ? p.location.latitude : undefined;
          const lng = typeof p?.location?.longitude === "number" ? p.location.longitude : undefined;
          const distanceMeters =
            typeof lat === "number" && typeof lng === "number"
              ? haversineMeters(origin.lat, origin.lng, lat, lng)
              : undefined;

          const existing = mergedById.get(placeId);
          if (!existing || existing.lat === undefined) {
            mergedById.set(placeId, {
              label,
              placeId,
              distanceMeters: distanceMeters ?? existing?.distanceMeters,
              lat,
              lng,
              source: "searchText",
            });
          }
        }
      }

      // Deduplicate by normalized label and sort strictly nearest-first
      const seenLabels = new Set<string>();
      const suggestions = Array.from(mergedById.values())
        .sort((a, b) => {
          const distA = typeof a.distanceMeters === "number" ? a.distanceMeters : Number.POSITIVE_INFINITY;
          const distB = typeof b.distanceMeters === "number" ? b.distanceMeters : Number.POSITIVE_INFINITY;
          return distA - distB;
        })
        .filter((s) => {
          const norm = s.label.trim().toLowerCase();
          if (seenLabels.has(norm)) return false;
          seenLabels.add(norm);
          return true;
        })
        .slice(0, 8);

      return res.json({ status: "OK", suggestions });
    } catch (error: any) {
      console.error("Places Suggest Proxy Error:", error?.message || error);
      return res.status(500).json({
        status: "ERROR",
        suggestions: [],
        error: { message: "Error searching places. Please try again." },
      });
    }
  });

  // Set Real Stripe Default Payment Method
  app.post("/api/payment-methods/:userId/:paymentMethodId/default", requireAppCheck, requireAuth, paymentLimiter, paymentAttemptAbuseLimiter, async (req, res) => {
    try {
      const { userId, paymentMethodId } = req.params;
      if ((req as any).user.uid !== userId) {
        return res.status(403).json({ error: "Forbidden: Not your payment method" });
      }

      if (!db) {
        return res.status(503).json({ error: "Database service unavailable" });
      }

      const userDoc = await db.collection("users").doc(userId).get();
      if (!userDoc.exists) {
        return res.status(404).json({ error: "User profile not found" });
      }

      const stripeCustomerId = userDoc.data()?.stripeCustomerId;
      if (!stripeCustomerId) {
        return res.status(400).json({ error: "No Stripe customer found for this profile" });
      }

      let stripe;
      try {
        stripe = getStripe();
      } catch (e) {
        if (process.env.NODE_ENV === "production" || process.env.ALLOW_MOCK_PAYMENTS !== "true") {
          return res.status(503).json({ error: "Stripe gateway is unconfigured." });
        }
        return res.json({ success: true, defaultPaymentMethodId: paymentMethodId, mock: true });
      }

      const result = await setCustomerDefaultPaymentMethod({
        stripe,
        stripeCustomerId,
        paymentMethodId,
      });

      res.json({ success: true, defaultPaymentMethodId: result.defaultPaymentMethodId });
    } catch (error: any) {
      console.error("Set Default Payment Method Error:", error);
      const status = error instanceof PaymentMethodRouteError ? error.statusCode : 500;
      res.status(status).json({ error: error.message || "Failed to update default payment method" });
    }
  });

  // Delete Saved Card (with ownership verification and automatic default promotion)
  app.delete("/api/payment-methods/:userId/:paymentMethodId", requireAppCheck, requireAuth, paymentLimiter, paymentAttemptAbuseLimiter, async (req, res) => {
    try {
      const { userId, paymentMethodId } = req.params;
      if ((req as any).user.uid !== userId) {
        return res.status(403).json({ error: "Forbidden: Not your payment method" });
      }

      if (!db) {
        return res.status(503).json({ error: "Database service unavailable" });
      }

      const userDoc = await db.collection("users").doc(userId).get();
      if (!userDoc.exists) {
        return res.status(404).json({ error: "User profile not found" });
      }

      const stripeCustomerId = userDoc.data()?.stripeCustomerId;
      if (!stripeCustomerId) {
        return res.status(400).json({ error: "No Stripe customer found for this profile" });
      }

      let stripe;
      try {
        stripe = getStripe();
      } catch (e) {
        if (process.env.NODE_ENV === "production" || process.env.ALLOW_MOCK_PAYMENTS !== "true") {
          return res.status(503).json({ error: "Stripe gateway is unconfigured." });
        }
        return res.json({ success: true, defaultPaymentMethodId: null, mock: true });
      }

      const result = await detachCustomerPaymentMethod({
        stripe,
        stripeCustomerId,
        paymentMethodId,
      });

      res.json({ success: true, detachedId: result.detachedId, defaultPaymentMethodId: result.defaultPaymentMethodId });
    } catch (error: any) {
      console.error("Delete Payment Method Error:", error);
      const status = error instanceof PaymentMethodRouteError ? error.statusCode : 500;
      res.status(status).json({ error: error.message || "Failed to delete payment method" });
    }
  });

  // Stripe Customer Portal Session (Manage subscriptions, cancel, update cards, invoices)
  app.post("/api/create-customer-portal-session", requireAuth, paymentLimiter, paymentAttemptAbuseLimiter, async (req, res) => {
    try {
      const authUid = (req as any).user.uid;
      const appUrl = getAuthoritativeAppUrl();
      const { returnUrl } = req.body;
      const finalReturnUrl = sanitizeRedirectUrl(returnUrl, appUrl, `/billing`);

      if (!db) {
        return res.status(503).json({ error: "Database service unavailable" });
      }

      const userDoc = await db.collection("users").doc(authUid).get();
      if (!userDoc.exists) {
        return res.status(404).json({ error: "User profile not found" });
      }

      const userData = userDoc.data();
      let customerId = typeof userData?.stripeCustomerId === "string" ? userData.stripeCustomerId.trim() : "";

      let stripe;
      try {
        stripe = getStripe();
      } catch (e) {
        return res.status(503).json({
          error: "Billing portal is currently unavailable: Stripe gateway is unconfigured.",
          code: "STRIPE_UNCONFIGURED"
        });
      }

      if (!customerId) {
        customerId = await ensureStripeCustomerIdForUser({
          db,
          stripe,
          userId: authUid,
        });
      }

      const portalSession = await stripe.billingPortal.sessions.create({
        customer: customerId,
        return_url: finalReturnUrl,
      });

      if (!portalSession?.url) {
        return res.status(502).json({
          error: "Stripe did not return a billing portal URL. Please retry or contact support."
        });
      }

      res.json({ url: portalSession.url });
    } catch (error: any) {
      console.error("Customer Portal Session Error:", error);
      const stripeStatus = Number(error?.statusCode);
      const status =
        stripeStatus >= 400 && stripeStatus < 500
          ? stripeStatus
          : stripeStatus === 503
          ? 503
          : 502;
      res.status(status).json({ error: error.message || "Failed to create Stripe billing portal session" });
    }
  });

  // Cancel Subscription at Next Renewal Date (Cancel at Period End)
  app.post("/api/cancel-subscription", requireAuth, paymentLimiter, paymentAttemptAbuseLimiter, async (req, res) => {
    try {
      const authUid = (req as any).user.uid;
      const { subscriptionType: requestedType = "tier", subscriptionId: requestedSubscriptionId } = req.body || {};

      if (!db) {
        return res.status(503).json({ error: "Database service unavailable" });
      }

      const userDoc = await db.collection("users").doc(authUid).get();
      if (!userDoc.exists) {
        return res.status(404).json({ error: "User profile not found" });
      }

      const userData = userDoc.data() || {};
      const verifiedTarget = resolveVerifiedSubscriptionTarget({
        userData,
        requestedType,
        requestedSubscriptionId,
        action: "cancel",
      });
      const subscriptionType = verifiedTarget.subscriptionType;
      const subId = verifiedTarget.subscriptionId;

      let fieldUpdates: any = {
        updatedAt: admin.firestore.FieldValue.serverTimestamp()
      };

      if (subscriptionType === "landlord") {
        fieldUpdates.homeownerCancelAtPeriodEnd = true;
        if (userData.homeownerCurrentPeriodEnd) fieldUpdates.homeownerCurrentPeriodEnd = userData.homeownerCurrentPeriodEnd;
      } else if (subscriptionType === "exclusive_leads") {
        const currentEnd = userData.exclusiveCurrentPeriodEnd;
        fieldUpdates.exclusiveCancelAtPeriodEnd = true;
        if (currentEnd) fieldUpdates.exclusiveCurrentPeriodEnd = currentEnd;
      } else if (subscriptionType === "video_pro") {
        const currentEnd = userData.videoProCurrentPeriodEnd;
        fieldUpdates.videoProCancelAtPeriodEnd = true;
        if (currentEnd) fieldUpdates.videoProCurrentPeriodEnd = currentEnd;
      } else if (subscriptionType === "appointments") {
        const currentEnd = userData.appointmentsCurrentPeriodEnd;
        fieldUpdates.appointmentsCancelAtPeriodEnd = true;
        if (currentEnd) fieldUpdates.appointmentsCurrentPeriodEnd = currentEnd;
      } else if (subscriptionType === "site_visit") {
        const currentEnd = userData.siteVisitCurrentPeriodEnd;
        fieldUpdates.siteVisitCancelAtPeriodEnd = true;
        if (currentEnd) fieldUpdates.siteVisitCurrentPeriodEnd = currentEnd;
      } else if (subscriptionType === "bookkeeping") {
        const currentEnd = userData.bookkeepingCurrentPeriodEnd;
        fieldUpdates.bookkeepingCancelAtPeriodEnd = true;
        if (currentEnd) fieldUpdates.bookkeepingCurrentPeriodEnd = currentEnd;
      } else if (subscriptionType === "gotham_saas") {
        fieldUpdates.gothamCancelAtPeriodEnd = true;
        const currentEnd = userData.gothamCurrentPeriodEnd || userData.currentPeriodEnd;
        if (currentEnd) {
          fieldUpdates.gothamCurrentPeriodEnd = currentEnd;
        }
      } else if (subscriptionType === "driver_gold") {
        const currentEnd = userData.driverCurrentPeriodEnd || userData.currentPeriodEnd;
        fieldUpdates.driverCancelAtPeriodEnd = true;
        if (currentEnd) {
          fieldUpdates.driverCurrentPeriodEnd = currentEnd;
        }
      } else if (subscriptionType === "driver_bookkeeping") {
        const currentEnd = userData.driverBookkeepingCurrentPeriodEnd;
        fieldUpdates.driverBookkeepingCancelAtPeriodEnd = true;
        if (currentEnd) {
          fieldUpdates.driverBookkeepingCurrentPeriodEnd = currentEnd;
        }
      } else {
        const currentEnd = userData.currentPeriodEnd;
        fieldUpdates.cancelAtPeriodEnd = true;
        if (currentEnd) fieldUpdates.currentPeriodEnd = currentEnd;
      }

      const hasMockSubscriptionId = isMockSubscriptionId(subId);
      const isExplicitMockSubscription = isExplicitMockSubscriptionAllowed(
        subId,
        process.env.NODE_ENV,
        process.env.ALLOW_MOCK_PAYMENTS
      );
      if (hasMockSubscriptionId && !isExplicitMockSubscription) {
        return res.status(409).json({ error: "Mock subscription IDs are only valid in non-production with ALLOW_MOCK_PAYMENTS=true." });
      }

      let stripe;
      try {
        stripe = getStripe();
      } catch (e) {
        if (!isExplicitMockSubscription) {
          return res.status(503).json({ error: "Stripe is unavailable; cancellation was not changed." });
        }
        await db.collection("users").doc(authUid).update(fieldUpdates);
        return res.json({
          success: true,
          mock: true,
          cancelAtPeriodEnd: true,
          currentPeriodEnd: fieldUpdates.currentPeriodEnd || fieldUpdates.homeownerCurrentPeriodEnd || fieldUpdates.exclusiveCurrentPeriodEnd || fieldUpdates.videoProCurrentPeriodEnd || fieldUpdates.appointmentsCurrentPeriodEnd || fieldUpdates.siteVisitCurrentPeriodEnd || fieldUpdates.bookkeepingCurrentPeriodEnd || fieldUpdates.gothamCurrentPeriodEnd || fieldUpdates.driverCurrentPeriodEnd || fieldUpdates.driverBookkeepingCurrentPeriodEnd,
          message: "Subscription set to cancel at the end of the current billing cycle without renewing."
        });
      }

      if (!isExplicitMockSubscription) {
        const liveSub = await stripe.subscriptions.retrieve(subId);
        const liveCustomer = typeof liveSub.customer === "string" ? liveSub.customer : liveSub.customer?.id;
        if (userData.stripeCustomerId && liveCustomer && liveCustomer !== userData.stripeCustomerId) {
          return res.status(403).json({ error: "Forbidden: Stripe subscription customer does not match the caller account." });
        }
        if (liveSub.status === "canceled") {
          return res.status(409).json({ error: "Subscription is already canceled in Stripe." });
        }

        const updatedSub = await stripe.subscriptions.update(subId, {
          cancel_at_period_end: true
        });

        const periodEndIso = new Date(updatedSub.current_period_end * 1000).toISOString();
        if (subscriptionType === "landlord") {
          fieldUpdates.homeownerCancelAtPeriodEnd = true;
          fieldUpdates.homeownerCurrentPeriodEnd = periodEndIso;
        } else if (subscriptionType === "exclusive_leads") {
          fieldUpdates.exclusiveCancelAtPeriodEnd = true;
          fieldUpdates.exclusiveCurrentPeriodEnd = periodEndIso;
        } else if (subscriptionType === "video_pro") {
          fieldUpdates.videoProCancelAtPeriodEnd = true;
          fieldUpdates.videoProCurrentPeriodEnd = periodEndIso;
        } else if (subscriptionType === "appointments") {
          fieldUpdates.appointmentsCancelAtPeriodEnd = true;
          fieldUpdates.appointmentsCurrentPeriodEnd = periodEndIso;
        } else if (subscriptionType === "site_visit") {
          fieldUpdates.siteVisitCancelAtPeriodEnd = true;
          fieldUpdates.siteVisitCurrentPeriodEnd = periodEndIso;
        } else if (subscriptionType === "bookkeeping") {
          fieldUpdates.bookkeepingCancelAtPeriodEnd = true;
          fieldUpdates.bookkeepingCurrentPeriodEnd = periodEndIso;
        } else if (subscriptionType === "gotham_saas") {
          fieldUpdates.gothamCancelAtPeriodEnd = true;
          fieldUpdates.gothamCurrentPeriodEnd = periodEndIso;
        } else if (subscriptionType === "driver_gold") {
          fieldUpdates.driverCancelAtPeriodEnd = true;
          fieldUpdates.driverCurrentPeriodEnd = periodEndIso;
        } else if (subscriptionType === "driver_bookkeeping") {
          fieldUpdates.driverBookkeepingCancelAtPeriodEnd = true;
          fieldUpdates.driverBookkeepingCurrentPeriodEnd = periodEndIso;
        } else {
          fieldUpdates.cancelAtPeriodEnd = true;
          fieldUpdates.currentPeriodEnd = periodEndIso;
        }
      }

      await db.collection("users").doc(authUid).update(fieldUpdates);

      res.json({
        success: true,
        cancelAtPeriodEnd: true,
        currentPeriodEnd: fieldUpdates.currentPeriodEnd || fieldUpdates.homeownerCurrentPeriodEnd || fieldUpdates.exclusiveCurrentPeriodEnd || fieldUpdates.videoProCurrentPeriodEnd || fieldUpdates.appointmentsCurrentPeriodEnd || fieldUpdates.siteVisitCurrentPeriodEnd || fieldUpdates.bookkeepingCurrentPeriodEnd || fieldUpdates.gothamCurrentPeriodEnd || fieldUpdates.driverCurrentPeriodEnd || fieldUpdates.driverBookkeepingCurrentPeriodEnd,
        message: "Subscription will cancel at the end of the current billing cycle. You will retain all benefits until your renewal date."
      });
    } catch (error: any) {
      console.error("Cancel Subscription Error:", error);
      sendHttpError(res, error, req);
    }
  });

  // Reactivate / Resume Subscription Before Period End
  app.post("/api/reactivate-subscription", requireAuth, paymentLimiter, paymentAttemptAbuseLimiter, async (req, res) => {
    try {
      const authUid = (req as any).user.uid;
      const { subscriptionType: requestedType = "tier", subscriptionId: requestedSubscriptionId } = req.body || {};

      if (!db) {
        return res.status(503).json({ error: "Database service unavailable" });
      }

      const userDoc = await db.collection("users").doc(authUid).get();
      if (!userDoc.exists) {
        return res.status(404).json({ error: "User profile not found" });
      }

      const userData = userDoc.data() || {};
      const verifiedTarget = resolveVerifiedSubscriptionTarget({
        userData,
        requestedType,
        requestedSubscriptionId,
        action: "reactivate",
      });
      const subscriptionType = verifiedTarget.subscriptionType;
      const subId = verifiedTarget.subscriptionId;

      let fieldUpdates: any = {
        updatedAt: admin.firestore.FieldValue.serverTimestamp()
      };

      if (subscriptionType === "landlord") {
        fieldUpdates.homeownerCancelAtPeriodEnd = false;
      } else if (subscriptionType === "exclusive_leads") {
        fieldUpdates.exclusiveCancelAtPeriodEnd = false;
      } else if (subscriptionType === "video_pro") {
        fieldUpdates.videoProCancelAtPeriodEnd = false;
      } else if (subscriptionType === "appointments") {
        fieldUpdates.appointmentsCancelAtPeriodEnd = false;
      } else if (subscriptionType === "site_visit") {
        fieldUpdates.siteVisitCancelAtPeriodEnd = false;
      } else if (subscriptionType === "bookkeeping") {
        fieldUpdates.bookkeepingCancelAtPeriodEnd = false;
      } else if (subscriptionType === "gotham_saas") {
        fieldUpdates.gothamCancelAtPeriodEnd = false;
      } else if (subscriptionType === "driver_gold") {
        fieldUpdates.driverCancelAtPeriodEnd = false;
      } else if (subscriptionType === "driver_bookkeeping") {
        fieldUpdates.driverBookkeepingCancelAtPeriodEnd = false;
      } else {
        fieldUpdates.cancelAtPeriodEnd = false;
      }

      const hasMockSubscriptionId = isMockSubscriptionId(subId);
      const isExplicitMockSubscription = isExplicitMockSubscriptionAllowed(
        subId,
        process.env.NODE_ENV,
        process.env.ALLOW_MOCK_PAYMENTS
      );
      if (hasMockSubscriptionId && !isExplicitMockSubscription) {
        return res.status(409).json({ error: "Mock subscription IDs are only valid in non-production with ALLOW_MOCK_PAYMENTS=true." });
      }

      let stripe;
      try {
        stripe = getStripe();
      } catch (e) {
        if (!isExplicitMockSubscription) {
          return res.status(503).json({ error: "Stripe is unavailable; reactivation was not changed." });
        }
        await db.collection("users").doc(authUid).update(fieldUpdates);
        return res.json({
          success: true,
          mock: true,
          cancelAtPeriodEnd: false,
          message: "Subscription successfully reactivated and will auto-renew normally."
        });
      }

      if (!isExplicitMockSubscription) {
        const liveSub = await stripe.subscriptions.retrieve(subId);
        const liveCustomer = typeof liveSub.customer === "string" ? liveSub.customer : liveSub.customer?.id;
        if (userData.stripeCustomerId && liveCustomer && liveCustomer !== userData.stripeCustomerId) {
          return res.status(403).json({ error: "Forbidden: Stripe subscription customer does not match the caller account." });
        }
        if (liveSub.status === "canceled") {
          return res.status(409).json({ error: "Subscription has already ended in Stripe and cannot be reactivated." });
        }
        await stripe.subscriptions.update(subId, {
          cancel_at_period_end: false
        });
      }

      await db.collection("users").doc(authUid).update(fieldUpdates);

      res.json({
        success: true,
        cancelAtPeriodEnd: false,
        message: "Subscription successfully reactivated! Auto-renewal is resumed."
      });
    } catch (error: any) {
      console.error("Reactivate Subscription Error:", error);
      sendHttpError(res, error, req);
    }
  });

  // Dispute Mediation Stake Stripe PaymentIntent (£25.00); never simulate payment success.
  app.post("/api/disputes/create-stake-intent", requireAuth, paymentLimiter, paymentAttemptAbuseLimiter, async (req, res) => {
    const authUid = (req as any).user.uid;
    const { jobId, disputeReason, technicalFaultReport, isPropertyDamage = false, photos = [] } = req.body || {};
    if (!jobId || typeof jobId !== "string") return res.status(400).json({ error: "jobId is required" });
    if (!db) return res.status(503).json({ error: "Database service unavailable" });
    try {
      let stripe;
      try { stripe = getStripe(); }
      catch (stripeError: any) {
        console.error("Stripe unavailable for mediation stake:", stripeError?.message || stripeError);
        return res.status(503).json({ error: "Payment service temporarily unavailable. Please try again shortly." });
      }
      let stakeAmountPence = 2500;
      try {
        const globalCfgSnap = await db.collection("platform_config").doc("global").get();
        const dynamicStake = Number(globalCfgSnap.exists ? globalCfgSnap.data()?.paidAddons?.milestoneEscrow?.homeownerMediationStake : NaN);
        if (Number.isFinite(dynamicStake) && dynamicStake > 0) {
          stakeAmountPence = Math.round(dynamicStake * 100);
        }
      } catch { /* fallback to canonical £25.00 */ }
      const result = await createMediationStakePaymentIntent(db, stripe, {
        jobId, userId: authUid, candidateAttemptId: db.collection("payment_attempts").doc().id,
        disputeReason, technicalFaultReport, isPropertyDamage, photos,
        stakeAmountPence,
        serverTimestamp: () => admin.firestore.FieldValue.serverTimestamp()
      });
      return res.json({
        success: true,
        clientSecret: result.paymentIntent.client_secret,
        paymentIntentId: result.paymentIntent.id,
        amount: Math.round(result.stakeAmountPence) / 100,
      });
    } catch (error: any) {
      console.error("Create Dispute Stake Intent Error:", error);
      const status = Number(error?.httpStatus) || 500;
      return res.status(status).json({ error: status === 500 ? "Failed to initiate mediation stake" : error.message });
    }
  });

  // =========================================================================
  // ADVERTISEMENTS SERVER-AUTHORITATIVE MANAGEMENT (H2 + Batch 7 Remediated)
  // =========================================================================

  // Server-Authoritative Toggle Active (Pause / Resume)
  app.post("/api/ads/:id/toggle-active", requireAuth, async (req, res) => {
    try {
      const { id } = req.params;
      const authUid = (req as any).user.uid;
      const isAdminUser = await checkIsAdmin((req as any).user);
      const result = await toggleAdActiveCommand({
        db,
        authUid,
        isAdminUser,
        adId: id,
      });
      return res.json(result);
    } catch (err: any) {
      console.error("Toggle ad active status error:", err);
      return sendHttpError(res, err, req);
    }
  });

  // Server-Authoritative Ad Top-Up from User Ad Wallet (preserves paused state unless resumeAfterTopup=true)
  app.post("/api/ads/:id/topup", requireAuth, paymentLimiter, paymentAttemptAbuseLimiter, async (req, res) => {
    try {
      const { id } = req.params;
      const authUid = (req as any).user.uid;
      const { amount, resumeAfterTopup } = req.body || {};
      const result = await topUpAdCampaignCommand({
        db,
        authUid,
        adId: id,
        amount,
        resumeAfterTopup: resumeAfterTopup === true,
      });
      return res.json(result);
    } catch (err: any) {
      console.error("Ad topup error:", err);
      return sendHttpError(res, err, req);
    }
  });

  // Server-Authoritative Banner Campaign Creation (£2.00/day canonical + pending_review moderation)
  app.post("/api/ads/create-banner", requireAuth, async (req, res) => {
    try {
      const authUid = (req as any).user.uid;
      const { headline, durationDays, targetCategories } = req.body || {};
      const result = await createBannerAdCommand({
        db,
        authUid,
        headline,
        durationDays,
        targetCategories,
      });
      return res.json(result);
    } catch (err: any) {
      console.error("Create banner campaign error:", err);
      return sendHttpError(res, err, req);
    }
  });

  // Server-Authoritative CPC Campaign Creation (AT-ADS-05, AT-ADS-13)
  app.post("/api/ads/create-cpc", requireAuth, async (req, res) => {
    try {
      if (!db) return res.status(503).json({ error: "Database service unavailable" });
      const authUid = (req as any).user.uid;
      const result = await createCpcCampaignCommand({
        db,
        authUid,
        ...(req.body || {}),
      });
      return res.status(201).json(result);
    } catch (err: any) {
      console.error("Create CPC campaign error:", err);
      return sendHttpError(res, err, req);
    }
  });

  // Server-Authoritative Smart Auto Top-Up Settings (AT-ADS-05)
  app.post("/api/ads/:id/auto-topup-settings", requireAuth, async (req, res) => {
    try {
      if (!db) return res.status(503).json({ error: "Database service unavailable" });
      const { id } = req.params;
      const authUid = (req as any).user.uid;
      const { autoTopUpEnabled, autoTopUpThreshold, autoTopUpAmount, autoTopUpMaxMonthlyCapGbp, lowBalanceAlertsEnabled } = req.body || {};
      const result = await updateAdAutoTopUpSettingsCommand({
        db,
        authUid,
        adId: id,
        autoTopUpEnabled: Boolean(autoTopUpEnabled),
        autoTopUpThreshold,
        autoTopUpAmount,
        autoTopUpMaxMonthlyCapGbp,
        lowBalanceAlertsEnabled,
      });
      return res.json(result);
    } catch (err: any) {
      console.error("Update ad auto top-up settings error:", err);
      return sendHttpError(res, err, req);
    }
  });

  // Server-Authoritative Scheduled / On-Demand Smart Auto Top-Up Execution (AT-ADS-05)
  app.post("/api/ads/:id/process-auto-topup", requireAuth, paymentLimiter, async (req, res) => {
    try {
      if (!db) return res.status(503).json({ error: "Database service unavailable" });
      const { id } = req.params;
      const authUid = (req as any).user.uid;
      const isAdminUser = await checkIsAdmin((req as any).user);
      const adSnap = await db.collection("advertisements").doc(id).get();
      if (!adSnap.exists) throw new NotFoundError("Advertisement not found");
      const adData = adSnap.data() || {};
      if (!isAdminUser && adData.advertiserUid !== authUid && adData.advertiserId !== authUid) {
        throw new ForbiddenError("Unauthorized to process auto top-up for this advertisement");
      }
      let stripeClient: any = null;
      try {
        stripeClient = getStripe();
      } catch {
        stripeClient = null;
      }
      const result = await processAdAutoTopUpCommand({ db, adId: id, stripeClient });
      return res.json(result);
    } catch (err: any) {
      console.error("Process ad auto top-up error:", err);
      return sendHttpError(res, err, req);
    }
  });

  // Server-Authoritative Creative Edit (resets approvalStatus to pending_review & retracts public_ads)
  app.post("/api/ads/:id/edit", requireAuth, async (req, res) => {
    try {
      if (!db) return res.status(503).json({ error: "Database service unavailable" });
      const { id } = req.params;
      const authUid = (req as any).user.uid;
      const { description, title } = req.body || {};
      const result = await editAdCreativeCommand({
        db,
        authUid,
        adId: id,
        description,
        title,
      });
      return res.json(result);
    } catch (err: any) {
      console.error("Edit ad creative error:", err);
      return sendHttpError(res, err, req);
    }
  });

  // Admin Moderation Endpoint for Advertisements (Approve / Reject)
  app.post("/api/ads/:id/moderate", requireAdmin, requireAdminTier("financial_operator", "moderating advertisements"), requireAdminScope({ portal: "anytrader", permissions: ["manage_adverts"], actionLabel: "moderating advertisements" }), async (req, res) => {
    try {
      if (!db) return res.status(503).json({ error: "Database service unavailable" });
      const { id } = req.params;
      const adminUid = (req as any).user.uid;
      const { decision, reason } = req.body || {};
      const result = await moderateAdCommand({
        db,
        adminUid,
        adId: id,
        decision,
        reason,
      });
      return res.json(result);
    } catch (err: any) {
      console.error("Moderate ad error:", err);
      return sendHttpError(res, err, req);
    }
  });

  // Server-Authoritative Campaign Deletion (atomically removes advertisements & retracts public_ads)
  app.delete("/api/ads/:id", requireAuth, async (req, res) => {
    try {
      if (!db) return res.status(503).json({ error: "Database service unavailable" });
      const { id } = req.params;
      const authUid = (req as any).user.uid;
      const isAdminUser = await checkIsAdmin((req as any).user);
      const result = await deleteAdCommand({
        db,
        authUid,
        isAdminUser,
        adId: id,
      });
      return res.json(result);
    } catch (err: any) {
      console.error("Delete ad campaign error:", err);
      return sendHttpError(res, err, req);
    }
  });

  // Server-Authoritative Quiet Period Off-Peak Flash Deals CRUD (Phase A1)
  app.post("/api/flash-deals", requireAuth, generalLimiter, async (req, res) => {
    try {
      if (!db) return res.status(503).json({ error: "Database service unavailable" });
      const authUid = (req as any).user.uid;
      const isAdminUser = await checkIsAdmin((req as any).user);
      const result = await createFlashDealCommand({
        db,
        authUid,
        isAdminUser,
        payload: req.body || {},
      });
      return res.status(201).json(result);
    } catch (err: any) {
      console.error("Create Flash Deal error:", err);
      return sendHttpError(res, err, req);
    }
  });

  app.patch("/api/flash-deals/:dealId", requireAuth, generalLimiter, async (req, res) => {
    try {
      if (!db) return res.status(503).json({ error: "Database service unavailable" });
      const authUid = (req as any).user.uid;
      const isAdminUser = await checkIsAdmin((req as any).user);
      const result = await updateFlashDealCommand({
        db,
        authUid,
        isAdminUser,
        dealId: req.params.dealId,
        payload: req.body || {},
      });
      return res.json(result);
    } catch (err: any) {
      console.error("Update Flash Deal error:", err);
      return sendHttpError(res, err, req);
    }
  });

  app.delete("/api/flash-deals/:dealId", requireAuth, generalLimiter, async (req, res) => {
    try {
      if (!db) return res.status(503).json({ error: "Database service unavailable" });
      const authUid = (req as any).user.uid;
      const isAdminUser = await checkIsAdmin((req as any).user);
      const result = await deleteFlashDealCommand({
        db,
        authUid,
        isAdminUser,
        dealId: req.params.dealId,
      });
      return res.json(result);
    } catch (err: any) {
      console.error("Delete Flash Deal error:", err);
      return sendHttpError(res, err, req);
    }
  });

  // Server-Authoritative Appointments & Bookable Services API (Phase B9)
  app.post("/api/appointments", requireAuth, generalLimiter, async (req, res) => {
    try {
      if (!db) return res.status(503).json({ error: "Database service unavailable" });
      const authUid = (req as any).user.uid;
      const result = await createAppointmentCommand({
        db,
        authUid,
        payload: req.body || {},
      });
      return res.status(201).json(result);
    } catch (err: any) {
      console.error("Create appointment error:", err);
      return sendHttpError(res, err, req);
    }
  });

  app.patch("/api/appointments/:appointmentId/status", requireAuth, generalLimiter, async (req, res) => {
    try {
      if (!db) return res.status(503).json({ error: "Database service unavailable" });
      const authUid = (req as any).user.uid;
      const isAdminUser = await checkIsAdmin((req as any).user);
      const result = await updateAppointmentStatusCommand({
        db,
        authUid,
        isAdminUser,
        appointmentId: req.params.appointmentId,
        payload: req.body || {},
      });
      return res.json(result);
    } catch (err: any) {
      console.error("Update appointment status error:", err);
      return sendHttpError(res, err, req);
    }
  });

  app.put("/api/appointments/settings", requireAuth, generalLimiter, async (req, res) => {
    try {
      if (!db) return res.status(503).json({ error: "Database service unavailable" });
      const authUid = (req as any).user.uid;
      const isAdminUser = await checkIsAdmin((req as any).user);
      const result = await updateAppointmentServicesCommand({
        db,
        authUid,
        isAdminUser,
        payload: req.body || {},
      });
      return res.json(result);
    } catch (err: any) {
      console.error("Update appointment settings error:", err);
      return sendHttpError(res, err, req);
    }
  });

  // =========================================================================
  // Site Visit to Invoice Add-On — Sprint 1 Commercial & Entitlement Routes
  // Strictly AnyTrader Tradespeople & Trade Businesses ONLY
  // =========================================================================
  app.get("/api/site-visit/entitlements", requireAuth, generalLimiter, async (req, res) => {
    try {
      if (!db) return res.status(503).json({ error: "Database service unavailable" });
      const authUid = (req as any).user.uid;
      const result = await getSiteVisitEntitlementsCommand({ db, uid: authUid });
      return res.json(result);
    } catch (err: any) {
      console.error("Site Visit entitlements error:", err);
      return sendHttpError(res, err, req);
    }
  });

  app.post("/api/site-visit/start-trial", requireAuth, paymentLimiter, async (req, res) => {
    try {
      if (!db) return res.status(503).json({ error: "Database service unavailable" });
      const authUid = (req as any).user.uid;
      const result = await startSiteVisitTrialCommand({ db, uid: authUid });
      return res.json(result);
    } catch (err: any) {
      console.error("Site Visit start trial error:", err);
      return sendHttpError(res, err, req);
    }
  });

  app.post("/api/site-visit/activate-included-solo", requireAuth, paymentLimiter, async (req, res) => {
    try {
      if (!db) return res.status(503).json({ error: "Database service unavailable" });
      const authUid = (req as any).user.uid;
      const result = await activatePlatinumIncludedSoloCommand({ db, uid: authUid });
      return res.json(result);
    } catch (err: any) {
      console.error("Site Visit Platinum included Solo activation error:", err);
      return sendHttpError(res, err, req);
    }
  });

  app.patch("/api/site-visit/company-settings", requireAuth, generalLimiter, async (req, res) => {
    try {
      if (!db) return res.status(503).json({ error: "Database service unavailable" });
      const authUid = (req as any).user.uid;
      const result = await updateSiteVisitCompanySettingsCommand({
        db,
        uid: authUid,
        payload: req.body || {},
      });
      return res.json(result);
    } catch (err: any) {
      console.error("Site Visit company settings update error:", err);
      return sendHttpError(res, err, req);
    }
  });

  // =========================================================================
  // Site Visit to Invoice Add-On — Sprint 2 Operational Routes
  // Customers, Price Book, Team Sub-Roles, Field Capture, Approval Queue
  // =========================================================================
  const handleSiteVisitError = (res: any, err: any, req: any, label: string) => {
    console.error(`${label}:`, err);
    if (err && err.statusCode === 402) {
      return res.status(402).json({
        error: err.message || "Site Visit subscription or trial quota limit reached.",
        code: err.code || "SITE_VISIT_LOCKED",
      });
    }
    return sendHttpError(res, err, req);
  };

  // Customers Directory
  app.get("/api/site-visit/customers", requireAuth, generalLimiter, async (req, res) => {
    try {
      if (!db) return res.status(503).json({ error: "Database service unavailable" });
      const result = await listSiteVisitCustomersCommand({
        db,
        uid: (req as any).user.uid,
        businessId: typeof req.query.businessId === "string" ? req.query.businessId : undefined,
      });
      return res.json(result);
    } catch (err: any) {
      return handleSiteVisitError(res, err, req, "Site Visit customers list error");
    }
  });

  app.post("/api/site-visit/customers", requireAuth, generalLimiter, async (req, res) => {
    try {
      if (!db) return res.status(503).json({ error: "Database service unavailable" });
      const { businessId, ...body } = req.body || {};
      const result = await createSiteVisitCustomerCommand({
        db,
        uid: (req as any).user.uid,
        businessId: typeof businessId === "string" ? businessId : undefined,
        rawBody: body,
      });
      return res.status(201).json(result);
    } catch (err: any) {
      return handleSiteVisitError(res, err, req, "Site Visit customer create error");
    }
  });

  app.patch("/api/site-visit/customers/:customerId", requireAuth, generalLimiter, async (req, res) => {
    try {
      if (!db) return res.status(503).json({ error: "Database service unavailable" });
      const { businessId, ...body } = req.body || {};
      const result = await updateSiteVisitCustomerCommand({
        db,
        uid: (req as any).user.uid,
        businessId: typeof businessId === "string" ? businessId : undefined,
        customerId: req.params.customerId,
        rawBody: body,
      });
      return res.json(result);
    } catch (err: any) {
      return handleSiteVisitError(res, err, req, "Site Visit customer update error");
    }
  });

  // Reusable Price Book
  app.get("/api/site-visit/price-book", requireAuth, generalLimiter, async (req, res) => {
    try {
      if (!db) return res.status(503).json({ error: "Database service unavailable" });
      const result = await listPriceBookItemsCommand({
        db,
        uid: (req as any).user.uid,
        businessId: typeof req.query.businessId === "string" ? req.query.businessId : undefined,
        includeArchived: req.query.includeArchived === "true",
      });
      return res.json(result);
    } catch (err: any) {
      return handleSiteVisitError(res, err, req, "Site Visit price book list error");
    }
  });

  app.post("/api/site-visit/price-book", requireAuth, generalLimiter, async (req, res) => {
    try {
      if (!db) return res.status(503).json({ error: "Database service unavailable" });
      const { businessId, ...body } = req.body || {};
      const result = await createPriceBookItemCommand({
        db,
        uid: (req as any).user.uid,
        businessId: typeof businessId === "string" ? businessId : undefined,
        rawBody: body,
      });
      return res.status(201).json(result);
    } catch (err: any) {
      return handleSiteVisitError(res, err, req, "Site Visit price book create error");
    }
  });

  app.patch("/api/site-visit/price-book/:itemId", requireAuth, generalLimiter, async (req, res) => {
    try {
      if (!db) return res.status(503).json({ error: "Database service unavailable" });
      const { businessId, ...body } = req.body || {};
      const result = await updatePriceBookItemCommand({
        db,
        uid: (req as any).user.uid,
        businessId: typeof businessId === "string" ? businessId : undefined,
        itemId: req.params.itemId,
        rawBody: body,
      });
      return res.json(result);
    } catch (err: any) {
      return handleSiteVisitError(res, err, req, "Site Visit price book update error");
    }
  });

  app.delete("/api/site-visit/price-book/:itemId", requireAuth, generalLimiter, async (req, res) => {
    try {
      if (!db) return res.status(503).json({ error: "Database service unavailable" });
      const result = await archivePriceBookItemCommand({
        db,
        uid: (req as any).user.uid,
        businessId: typeof req.query.businessId === "string" ? req.query.businessId : undefined,
        itemId: req.params.itemId,
      });
      return res.json(result);
    } catch (err: any) {
      return handleSiteVisitError(res, err, req, "Site Visit price book archive error");
    }
  });

  // Business Team Sub-Role Management
  app.get("/api/site-visit/team", requireAuth, generalLimiter, async (req, res) => {
    try {
      if (!db) return res.status(503).json({ error: "Database service unavailable" });
      const result = await listSiteVisitTeamMembersCommand({
        db,
        uid: (req as any).user.uid,
        businessId: typeof req.query.businessId === "string" ? req.query.businessId : undefined,
      });
      return res.json(result);
    } catch (err: any) {
      return handleSiteVisitError(res, err, req, "Site Visit team list error");
    }
  });

  app.post("/api/site-visit/team", requireAuth, generalLimiter, async (req, res) => {
    try {
      if (!db) return res.status(503).json({ error: "Database service unavailable" });
      const { businessId, ...body } = req.body || {};
      const result = await upsertSiteVisitTeamMemberCommand({
        db,
        uid: (req as any).user.uid,
        businessId: typeof businessId === "string" ? businessId : undefined,
        rawBody: body,
      });
      return res.status(201).json(result);
    } catch (err: any) {
      return handleSiteVisitError(res, err, req, "Site Visit team upsert error");
    }
  });

  app.delete("/api/site-visit/team/:memberUid", requireAuth, generalLimiter, async (req, res) => {
    try {
      if (!db) return res.status(503).json({ error: "Database service unavailable" });
      const result = await removeSiteVisitTeamMemberCommand({
        db,
        uid: (req as any).user.uid,
        businessId: typeof req.query.businessId === "string" ? req.query.businessId : undefined,
        memberUid: req.params.memberUid,
      });
      return res.json(result);
    } catch (err: any) {
      return handleSiteVisitError(res, err, req, "Site Visit team revoke error");
    }
  });

  // Site Visit Capture & Completion (Escrow Service Record vs Private Invoice)
  app.get("/api/site-visit/visits", requireAuth, generalLimiter, async (req, res) => {
    try {
      if (!db) return res.status(503).json({ error: "Database service unavailable" });
      const result = await listSiteVisitsCommand({
        db,
        uid: (req as any).user.uid,
        businessId: typeof req.query.businessId === "string" ? req.query.businessId : undefined,
      });
      return res.json(result);
    } catch (err: any) {
      return handleSiteVisitError(res, err, req, "Site Visit list error");
    }
  });

  app.post("/api/site-visit/visits", requireAuth, generalLimiter, async (req, res) => {
    try {
      if (!db) return res.status(503).json({ error: "Database service unavailable" });
      const { businessId, ...body } = req.body || {};
      const result = await createSiteVisitCommand({
        db,
        uid: (req as any).user.uid,
        businessId: typeof businessId === "string" ? businessId : undefined,
        rawBody: body,
      });
      return res.status(201).json(result);
    } catch (err: any) {
      return handleSiteVisitError(res, err, req, "Site Visit create error");
    }
  });

  app.patch("/api/site-visit/visits/:visitId", requireAuth, generalLimiter, async (req, res) => {
    try {
      if (!db) return res.status(503).json({ error: "Database service unavailable" });
      const { businessId, ...body } = req.body || {};
      const result = await updateSiteVisitCommand({
        db,
        uid: (req as any).user.uid,
        businessId: typeof businessId === "string" ? businessId : undefined,
        visitId: req.params.visitId,
        rawBody: body,
      });
      return res.json(result);
    } catch (err: any) {
      return handleSiteVisitError(res, err, req, "Site Visit update error");
    }
  });

  app.post("/api/site-visit/visits/:visitId/complete", requireAuth, paymentLimiter, async (req, res) => {
    try {
      if (!db) return res.status(503).json({ error: "Database service unavailable" });
      const { businessId, ...body } = req.body || {};
      const result = await completeSiteVisitCommand({
        db,
        uid: (req as any).user.uid,
        businessId: typeof businessId === "string" ? businessId : undefined,
        visitId: req.params.visitId,
        rawBody: body,
      });
      if (result.invoice?.isOverageInvoice === true && result.invoice?.id) {
        try {
          const targetBizId = String(result.invoice.businessId || (req as any).user.uid);
          const ownerSnap = await db.collection("users").doc(targetBizId).get();
          const ownerData = ownerSnap.exists ? ownerSnap.data() || {} : {};
          const activePlan = String(ownerData.siteVisitPlan || "solo").toLowerCase();
          const spec = (SITE_VISIT_PLAN_SPECS as any)[activePlan];
          const overageRateGbp = Number(spec?.overagePerInvoiceGbp || 0);
          if (overageRateGbp > 0) {
            await recordSiteVisitOverageUsage({
              db,
              stripe: stripeClient,
              businessId: targetBizId,
              invoiceId: String(result.invoice.id),
              invoiceNumber: String(result.invoice.invoiceNumber || result.invoice.id),
              plan: activePlan,
              overageRateGbp,
            });
          }
        } catch {
          // Non-fatal overage billing hook; invoice creation stays durable
        }
      }
      return res.json(result);
    } catch (err: any) {
      return handleSiteVisitError(res, err, req, "Site Visit complete error");
    }
  });

  // Approval Queue, Manual Payments & Voiding
  app.get("/api/site-visit/invoices", requireAuth, generalLimiter, async (req, res) => {
    try {
      if (!db) return res.status(503).json({ error: "Database service unavailable" });
      const result = await listSiteVisitInvoicesCommand({
        db,
        uid: (req as any).user.uid,
        businessId: typeof req.query.businessId === "string" ? req.query.businessId : undefined,
      });
      return res.json(result);
    } catch (err: any) {
      return handleSiteVisitError(res, err, req, "Site Visit invoices list error");
    }
  });

  app.post("/api/site-visit/invoices/:invoiceId/approve", requireAuth, paymentLimiter, async (req, res) => {
    try {
      if (!db) return res.status(503).json({ error: "Database service unavailable" });
      const { businessId, ...body } = req.body || {};
      const result = await approveSiteVisitInvoiceCommand({
        db,
        uid: (req as any).user.uid,
        businessId: typeof businessId === "string" ? businessId : undefined,
        invoiceId: req.params.invoiceId,
        rawBody: body,
      });
      return res.json(result);
    } catch (err: any) {
      return handleSiteVisitError(res, err, req, "Site Visit invoice approve error");
    }
  });

  app.post("/api/site-visit/invoices/:invoiceId/reject", requireAuth, generalLimiter, async (req, res) => {
    try {
      if (!db) return res.status(503).json({ error: "Database service unavailable" });
      const { businessId, ...body } = req.body || {};
      const result = await rejectSiteVisitInvoiceCommand({
        db,
        uid: (req as any).user.uid,
        businessId: typeof businessId === "string" ? businessId : undefined,
        invoiceId: req.params.invoiceId,
        rawBody: body,
      });
      return res.json(result);
    } catch (err: any) {
      return handleSiteVisitError(res, err, req, "Site Visit invoice reject error");
    }
  });

  app.post("/api/site-visit/invoices/:invoiceId/void", requireAuth, paymentLimiter, async (req, res) => {
    try {
      if (!db) return res.status(503).json({ error: "Database service unavailable" });
      const { businessId, ...body } = req.body || {};
      const result = await voidSiteVisitInvoiceCommand({
        db,
        uid: (req as any).user.uid,
        businessId: typeof businessId === "string" ? businessId : undefined,
        invoiceId: req.params.invoiceId,
        rawBody: body,
      });
      return res.json(result);
    } catch (err: any) {
      return handleSiteVisitError(res, err, req, "Site Visit invoice void error");
    }
  });

  app.post("/api/site-visit/invoices/:invoiceId/record-payment", requireAuth, paymentLimiter, async (req, res) => {
    try {
      if (!db) return res.status(503).json({ error: "Database service unavailable" });
      const { businessId, ...body } = req.body || {};
      const result = await recordSiteVisitManualPaymentCommand({
        db,
        uid: (req as any).user.uid,
        businessId: typeof businessId === "string" ? businessId : undefined,
        invoiceId: req.params.invoiceId,
        rawBody: body,
      });
      return res.json(result);
    } catch (err: any) {
      return handleSiteVisitError(res, err, req, "Site Visit invoice manual payment error");
    }
  });

  // =========================================================================
  // Site Visit to Invoice Add-On — Sprint 3 Pay Links, Delivery & Passport Sync
  // =========================================================================
  app.post("/api/site-visit/invoices/:invoiceId/pay-link", requireAuth, paymentLimiter, async (req, res) => {
    try {
      if (!db) return res.status(503).json({ error: "Database service unavailable" });
      const { businessId } = req.body || {};
      const originUrl = getAuthoritativeAppUrl();
      const result = await createSiteVisitPayLinkCommand({
        db,
        stripe: stripeClient,
        uid: (req as any).user.uid,
        businessId: typeof businessId === "string" ? businessId : undefined,
        invoiceId: req.params.invoiceId,
        originUrl,
      });
      return res.json(result);
    } catch (err: any) {
      return handleSiteVisitError(res, err, req, "Site Visit pay link error");
    }
  });

  app.post("/api/site-visit/invoices/:invoiceId/send", requireAuth, generalLimiter, async (req, res) => {
    try {
      if (!db) return res.status(503).json({ error: "Database service unavailable" });
      const { businessId, ...body } = req.body || {};
      const originUrl = getAuthoritativeAppUrl();
      const result = await sendSiteVisitInvoiceCommand({
        db,
        uid: (req as any).user.uid,
        businessId: typeof businessId === "string" ? businessId : undefined,
        invoiceId: req.params.invoiceId,
        rawBody: body,
        originUrl,
      });
      return res.json(result);
    } catch (err: any) {
      return handleSiteVisitError(res, err, req, "Site Visit invoice send error");
    }
  });

  app.post("/api/site-visit/visits/:visitId/sync-passport", requireAuth, generalLimiter, async (req, res) => {
    try {
      if (!db) return res.status(503).json({ error: "Database service unavailable" });
      const { businessId, ...body } = req.body || {};
      const result = await syncSiteVisitToPropertyPassportCommand({
        db,
        uid: (req as any).user.uid,
        businessId: typeof businessId === "string" ? businessId : undefined,
        visitId: req.params.visitId,
        rawBody: body,
      });
      return res.json(result);
    } catch (err: any) {
      return handleSiteVisitError(res, err, req, "Site Visit passport sync error");
    }
  });

  // Public Capability-Token Invoice View & 1-Tap Stripe Connect Checkout (No Login Required)
  app.get("/api/public/site-visit-invoice/:invoiceId", generalLimiter, async (req, res) => {
    try {
      if (!db) return res.status(503).json({ error: "Database service unavailable" });
      const token = typeof req.query.token === "string" ? req.query.token : "";
      const result = await getPublicSiteVisitInvoiceCommand({
        db,
        invoiceId: req.params.invoiceId,
        token,
      });
      return res.json(result);
    } catch (err: any) {
      return handleSiteVisitError(res, err, req, "Public Site Visit invoice read error");
    }
  });

  app.post("/api/public/site-visit-invoice/:invoiceId/checkout", paymentLimiter, async (req, res) => {
    try {
      if (!db) return res.status(503).json({ error: "Database service unavailable" });
      const token = String(req.body?.token || req.query.token || "").trim();
      const originUrl = getAuthoritativeAppUrl();
      const result = await createPublicSiteVisitCheckoutCommand({
        db,
        stripe: stripeClient,
        invoiceId: req.params.invoiceId,
        token,
        originUrl,
      });
      return res.json(result);
    } catch (err: any) {
      return handleSiteVisitError(res, err, req, "Public Site Visit checkout error");
    }
  });

  // Non-production dev confirmation helper when Stripe keys are not configured
  app.post("/api/public/site-visit-invoice/:invoiceId/mock-confirm", paymentLimiter, async (req, res) => {
    try {
      if (
        process.env.NODE_ENV === "production" ||
        process.env.ALLOW_MOCK_PAYMENTS !== "true" ||
        stripeClient
      ) {
        return res.status(403).json({ error: "Mock confirmation is disabled." });
      }
      if (!db) return res.status(503).json({ error: "Database service unavailable" });
      const token = String(req.body?.token || "").trim();
      const sessionId = String(req.body?.sessionId || "").trim();
      const publicInv = await getPublicSiteVisitInvoiceCommand({
        db,
        invoiceId: req.params.invoiceId,
        token,
      });
      const result = await fulfillSiteVisitInvoicePaymentCommand({
        db,
        invoiceId: req.params.invoiceId,
        sessionId: sessionId || `mock_${Date.now()}`,
        amountPaidPence: Math.round(Number(publicInv.remainingAmount || 0) * 100),
      });
      return res.json(result);
    } catch (err: any) {
      return handleSiteVisitError(res, err, req, "Public Site Visit mock confirm error");
    }
  });

  // =========================================================================
  // Site Visit to Invoice Add-On — Sprint 4 AI Drafting, Xero OAuth, VAT CSV & Admin Analytics
  // =========================================================================
  app.post("/api/site-visit/ai/draft-lines", requireAuth, aiLimiter, async (req, res) => {
    try {
      if (!db) return res.status(503).json({ error: "Database service unavailable" });
      const caller = (req as any).user;
      await assertAiBudgetAvailable(db, {
        operationName: "draftSiteVisitLines",
        userId: caller?.uid || null,
        isAdmin: Boolean(caller?.isAdmin || caller?.admin),
      });
      const { businessId, ...body } = req.body || {};
      const result = await draftSiteVisitLinesWithAiCommand({
        db,
        uid: caller.uid,
        businessId: typeof businessId === "string" ? businessId : undefined,
        rawBody: body,
      });
      void recordAiSpendIncrement(db, "draftSiteVisitLines", undefined, caller?.uid || null);
      return res.json(result);
    } catch (err: any) {
      return handleSiteVisitError(res, err, req, "Site Visit AI draft lines error");
    }
  });

  app.get("/api/site-visit/accounting/export-csv", requireAuth, generalLimiter, async (req, res) => {
    try {
      if (!db) return res.status(503).json({ error: "Database service unavailable" });
      const result = await exportSiteVisitAccountingCsvCommand({
        db,
        uid: (req as any).user.uid,
        businessId: typeof req.query.businessId === "string" ? req.query.businessId : undefined,
        fromDate: typeof req.query.fromDate === "string" ? req.query.fromDate : undefined,
        toDate: typeof req.query.toDate === "string" ? req.query.toDate : undefined,
      });
      return res.json(result);
    } catch (err: any) {
      return handleSiteVisitError(res, err, req, "Site Visit VAT CSV export error");
    }
  });

  // =========================================================================
  // AnyTrader Multi-Role Bookkeeping Suite (Phase 1: Trades & Field Services)
  // =========================================================================
  app.get("/api/bookkeeping/ledger", requireAuth, generalLimiter, async (req, res) => {
    try {
      if (!db) return res.status(503).json({ error: "Database service unavailable" });
      const preset = typeof req.query.preset === "string" ? req.query.preset : "tax_year";
      const result = await getBookkeepingLedgerCommand({
        db,
        uid: (req as any).user.uid,
        businessId: typeof req.query.businessId === "string" ? req.query.businessId : undefined,
        preset: (["monthly", "quarterly", "tax_year", "custom"].includes(preset)
          ? preset
          : "tax_year") as any,
        yearMonth: typeof req.query.yearMonth === "string" ? req.query.yearMonth : undefined,
        taxYear: typeof req.query.taxYear === "string" ? req.query.taxYear : undefined,
        quarter: req.query.quarter ? Number(req.query.quarter) : undefined,
        startDate: typeof req.query.startDate === "string" ? req.query.startDate : undefined,
        endDate: typeof req.query.endDate === "string" ? req.query.endDate : undefined,
        includeLegacyProjectExpenses: req.query.includeLegacyProjectExpenses !== "false",
        propertyId: typeof req.query.propertyId === "string" ? req.query.propertyId : undefined,
      });
      return res.json(result);
    } catch (err: any) {
      return sendHttpError(res, err, req);
    }
  });

  app.get("/api/bookkeeping/live-tax-summary", requireAuth, generalLimiter, async (req, res) => {
    try {
      if (!db) return res.status(503).json({ error: "Database service unavailable" });
      const result = await getLiveTaxYearSummaryCommand({
        db,
        uid: (req as any).user.uid,
      });
      return res.json(result);
    } catch (err: any) {
      return sendHttpError(res, err, req);
    }
  });

  app.post("/api/bookkeeping/start-trial", requireAuth, generalLimiter, async (req, res) => {
    try {
      if (!db) return res.status(503).json({ error: "Database service unavailable" });
      const result = await startBookkeepingTrialCommand({
        db,
        uid: (req as any).user.uid,
      });
      return res.json(result);
    } catch (err: any) {
      return sendHttpError(res, err, req);
    }
  });

  app.post("/api/bookkeeping/entries", requireAuth, generalLimiter, async (req, res) => {
    try {
      if (!db) return res.status(503).json({ error: "Database service unavailable" });
      const { businessId, ...body } = req.body || {};
      const result = await createBookkeepingEntryCommand({
        db,
        uid: (req as any).user.uid,
        businessId: typeof businessId === "string" ? businessId : undefined,
        rawBody: body,
      });
      return res.status(201).json(result);
    } catch (err: any) {
      return sendHttpError(res, err, req);
    }
  });

  app.patch("/api/bookkeeping/entries/:entryId", requireAuth, generalLimiter, async (req, res) => {
    try {
      if (!db) return res.status(503).json({ error: "Database service unavailable" });
      const { businessId, ...body } = req.body || {};
      const result = await updateBookkeepingEntryCommand({
        db,
        uid: (req as any).user.uid,
        businessId: typeof businessId === "string" ? businessId : undefined,
        entryId: req.params.entryId,
        rawBody: body,
      });
      return res.json(result);
    } catch (err: any) {
      return sendHttpError(res, err, req);
    }
  });

  app.delete("/api/bookkeeping/entries/:entryId", requireAuth, generalLimiter, async (req, res) => {
    try {
      if (!db) return res.status(503).json({ error: "Database service unavailable" });
      const result = await deleteBookkeepingEntryCommand({
        db,
        uid: (req as any).user.uid,
        businessId: typeof req.query.businessId === "string" ? req.query.businessId : undefined,
        entryId: req.params.entryId,
      });
      return res.json(result);
    } catch (err: any) {
      return sendHttpError(res, err, req);
    }
  });

  app.post(
    "/api/bookkeeping/ai/scan-receipt",
    requireAuth,
    aiLimiter,
    geminiJsonParser,
    async (req, res) => {
      try {
        if (!db) return res.status(503).json({ error: "Database service unavailable" });
        const caller = (req as any).user;
        await assertAiBudgetAvailable(db, {
          operationName: "scanBookkeepingReceipt",
          userId: caller?.uid || null,
          isAdmin: Boolean(caller?.isAdmin || caller?.admin),
        });
        const { businessId, ...body } = req.body || {};
        const result = await scanBookkeepingReceiptWithAiCommand({
          db,
          uid: (req as any).user.uid,
          businessId: typeof businessId === "string" ? businessId : undefined,
          rawBody: body,
        });
        void recordAiSpendIncrement(db, "scanBookkeepingReceipt", undefined, caller?.uid || null);
        return res.json(result);
      } catch (err: any) {
        return sendHttpError(res, err, req);
      }
    }
  );

  app.get("/api/bookkeeping/export/csv", requireAuth, generalLimiter, async (req, res) => {
    try {
      if (!db) return res.status(503).json({ error: "Database service unavailable" });
      const preset = typeof req.query.preset === "string" ? req.query.preset : "tax_year";
      const result = await exportBookkeepingAccountantCsvCommand({
        db,
        uid: (req as any).user.uid,
        businessId: typeof req.query.businessId === "string" ? req.query.businessId : undefined,
        preset: (["monthly", "quarterly", "tax_year", "custom"].includes(preset)
          ? preset
          : "tax_year") as any,
        yearMonth: typeof req.query.yearMonth === "string" ? req.query.yearMonth : undefined,
        taxYear: typeof req.query.taxYear === "string" ? req.query.taxYear : undefined,
        quarter: req.query.quarter ? Number(req.query.quarter) : undefined,
        startDate: typeof req.query.startDate === "string" ? req.query.startDate : undefined,
        endDate: typeof req.query.endDate === "string" ? req.query.endDate : undefined,
        includeLegacyProjectExpenses: req.query.includeLegacyProjectExpenses !== "false",
        propertyId: typeof req.query.propertyId === "string" ? req.query.propertyId : undefined,
      });
      return res.json(result);
    } catch (err: any) {
      return sendHttpError(res, err, req);
    }
  });

  app.get("/api/site-visit/integrations/xero/status", requireAuth, generalLimiter, async (req, res) => {
    try {
      if (!db) return res.status(503).json({ error: "Database service unavailable" });
      const originUrl = getAuthoritativeAppUrl();
      const result = await getXeroIntegrationStatusCommand({
        db,
        uid: (req as any).user.uid,
        businessId: typeof req.query.businessId === "string" ? req.query.businessId : undefined,
        originUrl,
      });
      return res.json(result);
    } catch (err: any) {
      return handleSiteVisitError(res, err, req, "Xero integration status error");
    }
  });

  app.get("/api/site-visit/integrations/xero/auth-url", requireAuth, generalLimiter, async (req, res) => {
    try {
      if (!db) return res.status(503).json({ error: "Database service unavailable" });
      const originUrl = getAuthoritativeAppUrl();
      const result = await createXeroAuthUrlCommand({
        db,
        uid: (req as any).user.uid,
        businessId: typeof req.query.businessId === "string" ? req.query.businessId : undefined,
        originUrl,
      });
      return res.json(result);
    } catch (err: any) {
      return handleSiteVisitError(res, err, req, "Xero auth URL error");
    }
  });

  app.get(
    ["/api/site-visit/integrations/xero/callback", "/api/site-visit/integrations/xero/callback/"],
    generalLimiter,
    async (req, res) => {
      const safeInlineJson = (val: unknown) =>
        JSON.stringify(val)
          .replace(/</g, "\\u003c")
          .replace(/>/g, "\\u003e")
          .replace(/&/g, "\\u0026")
          .replace(/\u2028/g, "\\u2028")
          .replace(/\u2029/g, "\\u2029");
      let targetOrigin = "https://anytrader.app";
      try {
        targetOrigin = new URL(getAuthoritativeAppUrl()).origin;
      } catch {
        targetOrigin = "https://anytrader.app";
      }

      try {
        if (!db) return res.status(503).send("<p>Database unavailable</p>");
        const code = typeof req.query.code === "string" ? req.query.code : "";
        const state = typeof req.query.state === "string" ? req.query.state : "";
        const result = await handleXeroOAuthCallbackCommand({ db, code, state });
        const safeTenant = String(result.tenantName || "Xero")
          .replace(/&/g, "&amp;")
          .replace(/</g, "&lt;")
          .replace(/>/g, "&gt;")
          .replace(/"/g, "&quot;");
        return res.type("html").send(`<!DOCTYPE html>
<html>
  <body style="font-family:system-ui,sans-serif;padding:24px;color:#000;">
    <h2>Connected to ${safeTenant}</h2>
    <p>You can close this window now.</p>
    <script>
      if (window.opener) {
        window.opener.postMessage({ type: 'XERO_OAUTH_SUCCESS', tenantName: ${safeInlineJson(String(result.tenantName || "Xero"))} }, ${safeInlineJson(targetOrigin)});
        window.close();
      } else {
        window.location.href = '/site-visits';
      }
    </script>
  </body>
</html>`);
      } catch (err: any) {
        const safeMsg = String(err?.message || "Xero connection failed")
          .replace(/&/g, "&amp;")
          .replace(/</g, "&lt;")
          .replace(/>/g, "&gt;")
          .replace(/"/g, "&quot;");
        return res.status(400).type("html").send(`<!DOCTYPE html>
<html>
  <body style="font-family:system-ui,sans-serif;padding:24px;color:#000;">
    <h2>Xero Connection Error</h2>
    <p>${safeMsg}</p>
    <script>
      if (window.opener) {
        window.opener.postMessage({ type: 'XERO_OAUTH_ERROR', error: ${safeInlineJson(String(err?.message || "Connection failed"))} }, ${safeInlineJson(targetOrigin)});
      }
    </script>
  </body>
</html>`);
      }
    }
  );

  app.post("/api/site-visit/integrations/xero/disconnect", requireAuth, generalLimiter, async (req, res) => {
    try {
      if (!db) return res.status(503).json({ error: "Database service unavailable" });
      const { businessId } = req.body || {};
      const result = await disconnectXeroIntegrationCommand({
        db,
        uid: (req as any).user.uid,
        businessId: typeof businessId === "string" ? businessId : undefined,
      });
      return res.json(result);
    } catch (err: any) {
      return handleSiteVisitError(res, err, req, "Xero disconnect error");
    }
  });

  app.post("/api/site-visit/integrations/xero/sync-invoice/:invoiceId", requireAuth, generalLimiter, async (req, res) => {
    try {
      if (!db) return res.status(503).json({ error: "Database service unavailable" });
      const { businessId } = req.body || {};
      const result = await syncSiteVisitInvoiceToXeroCommand({
        db,
        uid: (req as any).user.uid,
        businessId: typeof businessId === "string" ? businessId : undefined,
        invoiceId: req.params.invoiceId,
      });
      return res.json(result);
    } catch (err: any) {
      return handleSiteVisitError(res, err, req, "Xero invoice sync error");
    }
  });

  app.get("/api/admin/site-visit/analytics", requireAdmin, generalLimiter, async (req, res) => {
    try {
      if (!db) return res.status(503).json({ error: "Database service unavailable" });
      const result = await getSiteVisitAdminAnalyticsCommand({ db });
      return res.json(result);
    } catch (err: any) {
      return handleSiteVisitError(res, err, req, "Admin Site Visit analytics error");
    }
  });

  // Server-Authoritative Sponsored CPC Click & Impression Tracker (AT-ADS-11)
  app.post("/api/ads/:id/track", generalLimiter, async (req, res) => {
    try {
      if (!db) return res.status(503).json({ error: "Database service unavailable" });
      const { id } = req.params;
      const { eventType = "click", placement = "banner_ad" } = req.body || {};
      let viewerUid: string | null = null;
      const authHeader = req.headers.authorization;
      if (authHeader && authHeader.startsWith("Bearer ")) {
        try {
          const decoded = await verifyTokenSafely(authHeader.split("Bearer ")[1]);
          viewerUid = decoded?.uid || null;
        } catch {
          viewerUid = null;
        }
      }
      const rawIp = normalizeIpForRateLimiting(req.ip || req.socket.remoteAddress);
      const rawUa = String(req.headers["user-agent"] || "unknown").slice(0, 120);
      const viewerFingerprint = crypto.createHash("sha256").update(`${rawIp}|${rawUa}`).digest("hex").slice(0, 24);
      const result = await trackSponsoredAdEventCommand({
        db,
        adId: id,
        eventType: eventType === "impression" ? "impression" : "click",
        placement: placement === "search_feed" ? "search_feed" : "banner_ad",
        viewerUid,
        viewerFingerprint,
      });
      if (result.shouldTriggerAutoTopUp) {
        void (async () => {
          try {
            const stripeClient = getStripe();
            if (stripeClient) {
              await processAdAutoTopUpCommand({ db, adId: id, stripeClient });
            }
          } catch (autoErr) {
            console.warn("[Ads] Background Smart Auto Top-Up skipped:", (autoErr as any)?.message || autoErr);
          }
        })();
      }
      return res.json(result);
    } catch (err: any) {
      console.error("Track ad event error:", err);
      return sendHttpError(res, err, req);
    }
  });

  // Admin Public Ads Backfill Sync (AT-ADS-13, AT-PROJ-03)
  app.post("/api/admin/sync-public-ads", requireAdmin, requireAdminTier("financial_operator", "syncing public ads projection"), async (req, res) => {
    try {
      if (!db) {
        return res.status(503).json({ error: "Database service unavailable" });
      }
      const result = await backfillPublicAds(db);
      return res.json({ success: true, ...result });
    } catch (err: any) {
      console.error("Sync Public Ads Error:", err);
      return sendHttpError(res, err, req);
    }
  });

  // In-memory cache for live demand zones (15s TTL) to prevent excessive database read spikes
  let demandZonesCache: { timestamp: number; zones: any[] } | null = null;

  app.get("/api/rides/demand-zones", generalLimiter, async (req, res) => {
    try {
      if (!db) {
        return res.json({ success: true, zones: [] });
      }

      const now = Date.now();
      if (demandZonesCache && (now - demandZonesCache.timestamp) < 15000) {
        return res.json({ success: true, zones: demandZonesCache.zones });
      }

      const computed = await computeLiveDemandZonesAndSurge({ db, nowMs: now });
      demandZonesCache = { timestamp: now, zones: computed.zones };
      res.json({ success: true, zones: computed.zones });
    } catch (error: any) {
      if (error?.code === 7 || error?.message?.includes("PERMISSION_DENIED")) {
        demandZonesCache = { timestamp: Date.now(), zones: [] };
      } else {
        console.error("Error computing demand zones on server:", error);
      }
      res.json({ success: true, zones: [] });
    }
  });

  app.post("/api/admin/rides/invalidate-demand-cache", requireAdmin, async (_req, res) => {
    demandZonesCache = null;
    configCache.delete("rides");
    res.json({ success: true });
  });

  // Server-authoritative AnyRoller Launch Waitlist registration (R1-03)
  app.post("/api/anyroller/waitlist", generalLimiter, async (req, res) => {
    try {
      if (!db) {
        return res.status(503).json({ error: "Database service unavailable" });
      }
      const rawEmail = typeof req.body?.email === "string" ? req.body.email.trim().toLowerCase() : "";
      if (!rawEmail || rawEmail.length > 160 || !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(rawEmail)) {
        return res.status(400).json({ error: "Please enter a valid email address." });
      }

      const rawSource =
        typeof req.body?.source === "string" && req.body.source.trim().length > 0
          ? req.body.source.trim().slice(0, 80)
          : "book_taxi_coming_soon_modal";
      const rawRole =
        typeof req.body?.role === "string" && req.body.role.trim().length > 0
          ? req.body.role.trim().slice(0, 40)
          : "guest";

      let verifiedUid: string | null = null;
      const authHeader = req.headers.authorization;
      if (authHeader && authHeader.startsWith("Bearer ")) {
        try {
          const decoded = await verifyTokenSafely(authHeader.split("Bearer ")[1]);
          verifiedUid = decoded?.uid || null;
        } catch {
          verifiedUid = null;
        }
      }

      const entryId = crypto.createHash("sha256").update(rawEmail).digest("hex").slice(0, 32);
      const entryRef = db.collection("anyroller_waitlist").doc(entryId);
      const existingSnap = await entryRef.get();

      await entryRef.set(
        {
          email: rawEmail,
          uid: verifiedUid,
          role: rawRole,
          source: rawSource,
          deviceUserAgent: String(req.headers["user-agent"] || "").slice(0, 180),
          registeredAt: existingSnap.exists
            ? existingSnap.data()?.registeredAt || admin.firestore.FieldValue.serverTimestamp()
            : admin.firestore.FieldValue.serverTimestamp(),
          updatedAt: admin.firestore.FieldValue.serverTimestamp(),
        },
        { merge: true }
      );

      return res.json({
        success: true,
        alreadyRegistered: existingSnap.exists,
      });
    } catch (err: any) {
      console.error("AnyRoller waitlist registration error:", err);
      return sendHttpError(res, err, req);
    }
  });

  // Regional Launch Postcode Waitlist (AnyTrader + AnyRoller)
  app.post("/api/launch/waitlist", generalLimiter, async (req, res) => {
    try {
      if (!db) return res.status(503).json({ error: "Database service unavailable" });
      let verifiedUid: string | null = null;
      const authHeader = req.headers.authorization;
      if (authHeader && authHeader.startsWith("Bearer ")) {
        try {
          const decoded = await verifyTokenSafely(authHeader.split("Bearer ")[1]);
          verifiedUid = decoded?.uid || null;
        } catch {
          verifiedUid = null;
        }
      }
      const result = await executeJoinLaunchWaitlistCommand({
        db,
        callerUid: verifiedUid,
        rawInput: req.body,
      });
      return res.status(201).json(result);
    } catch (err: any) {
      return sendHttpError(res, err, req);
    }
  });

  app.get(
    "/api/admin/launch/waitlist",
    requireAdmin,
    requireAdminTier("support_readonly", "View regional launch postcode waitlist"),
    async (req, res) => {
      try {
        if (!db) return res.status(503).json({ error: "Database service unavailable" });
        const rawPortal = String(req.query.portal || "all").toLowerCase();
        const portal =
          rawPortal === "anytrader" || rawPortal === "anyroller" ? rawPortal : "all";
        const result = await listAdminLaunchWaitlist({
          db,
          portal,
          limit: Number(req.query.limit) || 500,
        });
        return res.json({ success: true, ...result });
      } catch (err: any) {
        return sendHttpError(res, err, req);
      }
    }
  );

  app.post(
    "/api/admin/launch/waitlist/notify",
    requireAdmin,
    requireAdminTier("financial_operator", "Notify launch waitlist users for opened postcode area"),
    async (req, res) => {
      try {
        if (!db) return res.status(503).json({ error: "Database service unavailable" });
        const adminUser = (req as any).user;
        const result = await notifyLaunchWaitlistAreaCommand({
          db,
          adminUid: adminUser.uid,
          adminEmail: adminUser.email || "",
          postcodeRule: String(req.body?.postcodeRule || ""),
          portal: req.body?.portal === "anyroller" ? "anyroller" : "anytrader",
          roles: Array.isArray(req.body?.roles) ? req.body.roles : undefined,
          customMessage:
            typeof req.body?.customMessage === "string" ? req.body.customMessage.slice(0, 400) : undefined,
          appUrl: getAuthoritativeAppUrl(),
        });
        return res.json(result);
      } catch (err: any) {
        return sendHttpError(res, err, req);
      }
    }
  );

  // User Relocation / Profile Postcode Change Requests (with Supporting Documents)
  app.post("/api/account/postcode-change-requests", requireAuth, generalLimiter, async (req, res) => {
    try {
      if (!db) return res.status(503).json({ error: "Database service unavailable" });
      const caller = (req as any).user;
      const result = await executeCreatePostcodeChangeRequestCommand({
        db,
        caller: { uid: caller.uid, email: caller.email || null },
        rawInput: req.body,
      });
      return res.status(201).json(result);
    } catch (err: any) {
      return sendHttpError(res, err, req);
    }
  });

  app.get("/api/account/postcode-change-requests/mine", requireAuth, async (req, res) => {
    try {
      if (!db) return res.status(503).json({ error: "Database service unavailable" });
      const caller = (req as any).user;
      const snap = await db
        .collection("postcode_change_requests")
        .where("userId", "==", caller.uid)
        .limit(20)
        .get();
      const requests = snap.docs
        .map((d: any) => ({ id: d.id, ...d.data() }))
        .sort((a: any, b: any) => String(b.createdAt || "").localeCompare(String(a.createdAt || "")));
      return res.json({ success: true, requests });
    } catch (err: any) {
      return sendHttpError(res, err, req);
    }
  });

  app.get(
    "/api/admin/postcode-change-requests",
    requireAdmin,
    requireAdminTier("support_readonly", "View relocation postcode change requests"),
    async (req, res) => {
      try {
        if (!db) return res.status(503).json({ error: "Database service unavailable" });
        const statusFilter = String(req.query.status || "all").toLowerCase();
        const snap = await db.collection("postcode_change_requests").limit(200).get();
        const requests = snap.docs
          .map((d: any) => ({ id: d.id, ...d.data() }))
          .filter((r: any) => statusFilter === "all" || r.status === statusFilter)
          .sort((a: any, b: any) => String(b.createdAt || "").localeCompare(String(a.createdAt || "")));
        return res.json({ success: true, requests });
      } catch (err: any) {
        return sendHttpError(res, err, req);
      }
    }
  );

  app.post(
    "/api/admin/postcode-change-requests/:requestId/review",
    requireAdmin,
    requireAdminTier("financial_operator", "Approve or reject relocation postcode change request"),
    async (req, res) => {
      try {
        if (!db) return res.status(503).json({ error: "Database service unavailable" });
        const adminUser = (req as any).user;
        const rawDecision = String(req.body?.decision || "").toLowerCase();
        const decision =
          rawDecision === "approved" || rawDecision === "approve"
            ? "approved"
            : rawDecision === "rejected" || rawDecision === "reject"
              ? "rejected"
              : null;
        if (!decision) {
          throw new BadRequestError("decision must be 'approved' or 'rejected'.");
        }
        const result = await executeReviewPostcodeChangeRequestCommand({
          db,
          requestId: req.params.requestId,
          decision,
          reviewNotes: typeof req.body?.reviewNotes === "string" ? req.body.reviewNotes : "",
          adminUid: adminUser.uid,
          adminEmail: adminUser.email || "",
        });
        return res.json(result);
      } catch (err: any) {
        return sendHttpError(res, err, req);
      }
    }
  );

  // AnyRoller Independent Regional Launch & Coverage Postcode Controls
  app.post(
    "/api/admin/anyroller/launch-postcodes",
    requireAdmin,
    requireAdminScope({ portal: "anyroller", permissions: ["manage_rides"], minTier: "financial_operator" }),
    async (req, res) => {
      try {
        if (!db) return res.status(503).json({ error: "Database service unavailable" });
        const adminUser = (req as any).user;
        const { validRules, invalidRules } = sanitizeAllowedPostcodesList(req.body?.anyrollerAllowedPostcodes);
        if (invalidRules.length > 0) {
          throw new BadRequestError(
            `Invalid UK postcode rule(s): ${invalidRules.slice(0, 5).join(", ")}`
          );
        }
        const rawEnabled =
          req.body?.anyrollerPostcodeRestrictionsEnabled !== undefined
            ? Boolean(req.body.anyrollerPostcodeRestrictionsEnabled)
            : Boolean(req.body?.anyrollerLaunchRestrictionsEnabled);
        const resolved = resolveAnyRollerLaunchPostcodePolicy({
          anyrollerPostcodeRestrictionsEnabled: rawEnabled,
          anyrollerRestrictDriverSignup: req.body?.anyrollerRestrictDriverSignup !== false,
          anyrollerRestrictRideBooking: req.body?.anyrollerRestrictRideBooking !== false,
          anyrollerRequireLocationCrossCheck: Boolean(req.body?.anyrollerRequireLocationCrossCheck),
          anyrollerLocationMaxDistanceMiles: req.body?.anyrollerLocationMaxDistanceMiles,
          anyrollerAllowedPostcodes: validRules,
          anyrollerRestrictedAreaMessage: req.body?.anyrollerRestrictedAreaMessage,
        });
        if (resolved.enabled && resolved.allowedPostcodes.length === 0) {
          throw new BadRequestError(
            "Add at least one UK postcode area or district before enabling AnyRoller postcode restrictions."
          );
        }
        const nowIso = new Date().toISOString();
        await db.collection("platform_config").doc("rides").set(
          {
            anyrollerPostcodeRestrictionsEnabled: resolved.enabled,
            anyrollerRestrictDriverSignup: resolved.restrictDriverSignup,
            anyrollerRestrictRideBooking: resolved.restrictRideBooking,
            anyrollerRequireLocationCrossCheck: resolved.requireLocationCrossCheck,
            anyrollerLocationMaxDistanceMiles: resolved.locationMaxDistanceMiles,
            anyrollerAllowedPostcodes: resolved.allowedPostcodes,
            anyrollerRestrictedAreaMessage: resolved.restrictedAreaMessage,
            updatedAt: nowIso,
            updatedBy: adminUser.uid,
          },
          { merge: true }
        );
        configCache.delete("rides");
        await db.collection("admin_audit_logs").add({
          action: "ANYROLLER_LAUNCH_POSTCODES_UPDATED",
          adminUid: adminUser.uid,
          adminEmail: adminUser.email || "",
          enabled: resolved.enabled,
          restrictDriverSignup: resolved.restrictDriverSignup,
          restrictRideBooking: resolved.restrictRideBooking,
          allowedPostcodesCount: resolved.allowedPostcodes.length,
          timestamp: nowIso,
        });
        return res.json({ success: true, policy: resolved });
      } catch (err: any) {
        return sendHttpError(res, err, req);
      }
    }
  );

  // Privacy-safe nearby online drivers for passenger map (no driver UIDs, names, or PII)
  app.get("/api/rides/nearby-drivers", requireAuth, generalLimiter, async (req, res) => {
    try {
      if (!db) return res.status(503).json({ error: "Database backend unavailable" });
      const caller = (req as any).user;
      const lat = Number(req.query.lat);
      const lng = Number(req.query.lng);
      const dropoffLat = req.query.dropoffLat !== undefined ? Number(req.query.dropoffLat) : undefined;
      const dropoffLng = req.query.dropoffLng !== undefined ? Number(req.query.dropoffLng) : undefined;
      const radiusMiles = req.query.radiusMiles !== undefined ? Number(req.query.radiusMiles) : undefined;
      const vehicleCategory =
        typeof req.query.vehicleCategory === "string" ? req.query.vehicleCategory : undefined;
      const isPetFriendly = req.query.isPetFriendly === "true";
      const excludeDriverId =
        typeof req.query.excludeDriverId === "string" && req.query.excludeDriverId.trim()
          ? req.query.excludeDriverId.trim().slice(0, 128)
          : undefined;

      const result = await getSanitizedNearbyDrivers({
        db,
        lat,
        lng,
        dropoffLat,
        dropoffLng,
        radiusMiles,
        vehicleCategory,
        isPetFriendly,
        excludeUid: caller?.uid,
        excludeDriverId,
      });
      res.json(result);
    } catch (error: any) {
      sendHttpError(res, error, req);
    }
  });

  // Server-Authoritative Initial Ride Booking Creation (prevents client-side fare tampering)
  app.post("/api/rides/create", requireAppCheck, requireAuth, generalLimiter, async (req, res) => {
    try {
      if (!db) return res.status(503).json({ error: "Database backend unavailable" });
      const caller = (req as any).user;
      const result = await executeCreateRideBookingCommand({
        db,
        caller,
        body: req.body || {},
      });

      const messaging = getFirebaseMessagingClient();
      void runFairnessDispatchForRide({
        db,
        rideId: result.rideId,
        messagingClient: messaging,
        force: true,
      }).catch(() => {});

      res.json(result);
    } catch (error: any) {
      console.error("Create Ride Booking Error:", error);
      sendHttpError(res, error, req);
    }
  });

  // Server-Authoritative Passenger Journey Update (pre-accept draft/pending/offered edits & post-accept route edits)
  app.post("/api/rides/:rideId/passenger-update", requireAppCheck, requireAuth, generalLimiter, async (req, res) => {
    try {
      if (!db) return res.status(503).json({ error: "Database backend unavailable" });
      const caller = (req as any).user;
      const result = await executePassengerUpdateRideCommand({
        db,
        caller,
        rideId: req.params.rideId,
        body: req.body || {},
      });

      const messaging = getFirebaseMessagingClient();
      if (result.isActiveRideEdit && result.assignedDriverId) {
        void notifyRideCounterpartyPush({
          db,
          messagingClient: messaging,
          rideId: result.rideId,
          recipientId: result.assignedDriverId,
          title: "Journey Updated by Passenger",
          body: result.editSummary || "Your passenger updated the trip route or stops. Check the updated route.",
          eventType: "ride_journey_updated",
          channelId: RIDE_UPDATES_CHANNEL_ID,
          extraData: {
            journeyRevision: String(result.journeyRevision),
            fareEstimate: String(result.fareEstimate),
            previousFareEstimate: String(result.previousFareEstimate),
            fareDeltaGbp: String(result.fareDeltaGbp),
            dropoff: result.dropoff,
            dropoffLat: String(result.dropoffLat),
            dropoffLng: String(result.dropoffLng),
            stopsCount: String(result.stops.length),
            editSummary: result.editSummary,
          },
        });
        if (
          result.stackedUpdate?.queuedPassengerId &&
          result.stackedUpdate.queuedRideId &&
          result.stackedUpdate.addedDelayMins >= 2
        ) {
          void notifyRideCounterpartyPush({
            db,
            messagingClient: messaging,
            rideId: result.stackedUpdate.queuedRideId,
            recipientId: result.stackedUpdate.queuedPassengerId,
            title: "Driver Delayed — Current Trip Extended",
            body: `Your driver's current trip was extended by ~${result.stackedUpdate.addedDelayMins} mins. Open AnyRoller to keep waiting or find another driver.`,
            eventType: "ride_stacked_delayed",
            channelId: RIDE_UPDATES_CHANNEL_ID,
            extraData: {
              stackedDriverDelay: String(result.stackedUpdate.addedDelayMins),
            },
          });
        }
      } else if (result.shouldRedispatch) {
        void runFairnessDispatchForRide({
          db,
          rideId: result.rideId,
          messagingClient: messaging,
          force: true,
        }).catch(() => {});
      }

      res.json(result);
    } catch (error: any) {
      console.error("Passenger Update Ride Error:", error);
      sendHttpError(res, error, req);
    }
  });

  // Server-Authoritative Passenger Tip Endpoint (enforces strict £50 max cap + instant driver push)
  app.post("/api/rides/:rideId/tip", requireAppCheck, requireAuth, generalLimiter, async (req, res) => {
    try {
      if (!db) return res.status(503).json({ error: "Database backend unavailable" });
      const caller = (req as any).user;
      const result = await executeAddRideTipCommand({
        db,
        caller,
        rideId: req.params.rideId,
        tipAmount: req.body?.tipAmount,
      });

      if (result.assignedDriverId && result.tipAmount > 0) {
        const messaging = getFirebaseMessagingClient();
        void notifyRideCounterpartyPush({
          db,
          messagingClient: messaging,
          rideId: result.rideId,
          recipientId: result.assignedDriverId,
          title: "Passenger Added a Tip!",
          body: `Your passenger added a £${result.tipAmount.toFixed(2)} tip (100% yours).`,
          eventType: "ride_tip_added",
          channelId: RIDE_UPDATES_CHANNEL_ID,
          extraData: {
            tipAmount: String(result.tipAmount),
          },
        });
      }

      res.json(result);
    } catch (error: any) {
      console.error("Passenger Tip Ride Error:", error);
      sendHttpError(res, error, req);
    }
  });

  // Server-Authoritative Reassign Delayed Driver ("Find Another" during accepted stacked delay)
  app.post("/api/rides/:rideId/reassign", requireAppCheck, requireAuth, generalLimiter, async (req, res) => {
    try {
      if (!db) return res.status(503).json({ error: "Database backend unavailable" });
      const caller = (req as any).user;
      const result = await executeReassignDelayedRideCommand({
        db,
        caller,
        rideId: req.params.rideId,
      });

      const messaging = getFirebaseMessagingClient();
      if (result.previousDriverId) {
        void notifyRideCounterpartyPush({
          db,
          messagingClient: messaging,
          rideId: result.rideId,
          recipientId: result.previousDriverId,
          title: "Ride Reassigned",
          body: "The passenger chose to find another driver due to delay.",
          eventType: "ride_reassigned",
          channelId: RIDE_UPDATES_CHANNEL_ID,
        });
      }

      void runFairnessDispatchForRide({
        db,
        rideId: result.rideId,
        messagingClient: messaging,
        force: true,
      }).catch(() => {});

      res.json(result);
    } catch (error: any) {
      console.error("Reassign Delayed Ride Error:", error);
      sendHttpError(res, error, req);
    }
  });

  // Server-Authoritative Unified Hybrid Ride Offer Dispatch (Waves 1-2 Exclusive Fairness -> Wave 3 Broadcast Fallback)
  app.post(
    "/api/rides/:rideId/dispatch-offers",
    requireAppCheck,
    requireAuth,
    AbuseDefenseEngine.createMiddleware("NOTIFICATION_SEND"),
    async (req, res) => {
      try {
        if (!db) return res.status(503).json({ error: "Database backend unavailable" });
        const caller = (req as any).user;
        const messaging = getFirebaseMessagingClient();

        if (req.body?.mode === "broadcast") {
          const result = await dispatchRideOffersCommand({
            db,
            caller,
            rideId: req.params.rideId,
            messagingClient: messaging,
            radiusMiles: req.body?.radiusMiles,
            maxDrivers: req.body?.maxDrivers,
            force: req.body?.force === true,
          });
          return res.json(result);
        }

        // Verify caller is the ride passenger or an admin before invoking unified fairness dispatcher
        const cleanRideId = String(req.params.rideId || "").trim();
        if (!cleanRideId) return res.status(400).json({ error: "Valid rideId is required." });
        const rideSnap = await db.collection("ride_requests").doc(cleanRideId).get();
        if (!rideSnap.exists) return res.status(404).json({ error: "Ride request not found." });
        const rideData = rideSnap.data() || {};
        const passengerId = rideData.passengerId || rideData.riderId || rideData.userId;
        const isAdmin = caller?.isAdmin === true || caller?.admin === true;
        if (!isAdmin && (!passengerId || passengerId !== caller?.uid)) {
          return res.status(403).json({ error: "You are not authorized to dispatch offers for this ride." });
        }

        const cachedRides = await getCachedConfig("rides").catch(() => null);
        const maxDailyDriverHours =
          cachedRides && Number(cachedRides.maxDailyDriverHours) > 0
            ? Number(cachedRides.maxDailyDriverHours)
            : 12;
        const exclusiveTimeoutMs =
          cachedRides && Number(cachedRides.dispatchTimeoutSeconds) >= 5
            ? Math.min(60, Number(cachedRides.dispatchTimeoutSeconds)) * 1000
            : 15_000;
        const defaultRadius =
          cachedRides && Number(cachedRides.dispatchRadiusMiles) >= 1
            ? Math.min(50, Number(cachedRides.dispatchRadiusMiles))
            : 15;

        const result = await runFairnessDispatchForRide({
          db,
          rideId: cleanRideId,
          messagingClient: messaging,
          maxDailyDriverHours,
          exclusiveTimeoutMs,
          radiusMiles: Number(req.body?.radiusMiles) > 0 ? Number(req.body.radiusMiles) : defaultRadius,
          force: req.body?.force === true,
        });
        res.json({
          ...result,
          throttled: result.reason === "cooldown" || result.reason === "scheduled_future",
        });
      } catch (error: any) {
        console.error("Dispatch Ride Offers Error:", error);
        sendHttpError(res, error, req);
      }
    }
  );

  // Server-Authoritative Ride Acceptance (V8.3 Task 35-B Hardened against Driver Privilege Escalation & Impersonation)
  app.post("/api/rides/accept", requireAppCheck, requireAuth, async (req, res) => {
    try {
      if (!db) throw new BadRequestError("Database not initialized");
      const caller = (req as any).user;

      const result = await executeAcceptRideCommand({
        db,
        caller,
        body: req.body || {},
      });

      if (result.passengerId) {
        const isStackedAccept = result.isStackedAccept === true;
        void notifyRideCounterpartyPush({
          db,
          messagingClient: getFirebaseMessagingClient(),
          rideId: result.rideId,
          recipientId: result.passengerId,
          title: isStackedAccept
            ? "Driver Assigned — Finishing Nearby Drop-Off"
            : "Driver On The Way",
          body: isStackedAccept
            ? "Your driver accepted your ride and is dropping off a passenger nearby first. They will head straight to you next!"
            : "A driver has accepted your ride request and is heading to your pickup.",
          eventType: isStackedAccept ? "ride_accepted_stacked" : "ride_accepted",
          channelId: RIDE_UPDATES_CHANNEL_ID,
          extraData: {
            driverId: result.driverId,
            isStacked: String(isStackedAccept),
          },
        });
      }

      res.json(result);
    } catch (error: any) {
      console.error("Accept Ride Error:", error);
      sendHttpError(res, error, req);
    }
  });

  // Server-Authoritative Bidirectional Ride Block / Unblock (Passenger <-> Driver + Admin override)
  app.post("/api/rides/block-user", requireAppCheck, requireAuth, generalLimiter, async (req, res) => {
    try {
      if (!db) return res.status(503).json({ error: "Database backend unavailable" });
      const caller = (req as any).user;
      const result = await executeUpdateRideBlocklistCommand({
        db,
        caller,
        targetUid: req.body?.targetUid,
        direction: req.body?.direction,
        action: req.body?.action,
        ownerUid: req.body?.ownerUid,
      });
      res.json(result);
    } catch (error: any) {
      console.error("Update Ride Blocklist Error:", error);
      sendHttpError(res, error, req);
    }
  });

  // Server-Authoritative Live SOS Alert Submission (Passenger & Driver)
  app.post("/api/rides/sos", requireAppCheck, requireAuth, generalLimiter, async (req, res) => {
    try {
      if (!db) return res.status(503).json({ error: "Database backend unavailable" });
      const caller = (req as any).user;
      const result = await executeCreateSosAlertCommand({
        db,
        caller,
        body: req.body || {},
      });
      res.json(result);
    } catch (error: any) {
      console.error("Create SOS Alert Error:", error);
      sendHttpError(res, error, req);
    }
  });

  // Server-Authoritative Admin SOS Status Management
  app.patch("/api/admin/sos/:alertId", requireAppCheck, requireAuth, requireAdmin, async (req, res) => {
    try {
      if (!db) return res.status(503).json({ error: "Database backend unavailable" });
      const caller = (req as any).user;
      const result = await executeUpdateSosAlertCommand({
        db,
        caller,
        alertId: req.params.alertId,
        status: req.body?.status,
        adminNotes: req.body?.adminNotes,
      });
      res.json(result);
    } catch (error: any) {
      console.error("Update SOS Alert Error:", error);
      sendHttpError(res, error, req);
    }
  });

  // Server-Authoritative Admin Account Suspension / Reactivation (Immediate lock + pre-pickup cleanup + safe in-progress grace)
  app.post(
    "/api/admin/users/:uid/suspension",
    requireAppCheck,
    requireAuth,
    requireAdmin,
    requireAdminScope({ portal: "anyroller", minTier: "financial_operator", permissions: ["manage_drivers", "manage_users"], actionLabel: "suspending AnyRoller accounts" }),
    async (req, res) => {
    try {
      if (!db) return res.status(503).json({ error: "Database backend unavailable" });
      const caller = (req as any).user;
      const result = await executeAdminSetUserSuspensionCommand({
        db,
        caller,
        targetUid: req.params.uid,
        suspend: req.body?.suspend === true,
        reason: req.body?.reason,
        messagingClient: getFirebaseMessagingClient(),
      });
      res.json(result);
    } catch (error: any) {
      console.error("Admin User Suspension Error:", error);
      sendHttpError(res, error, req);
    }
  });

  // Server-Authoritative Admin Manual Ride Dispatch
  app.post(
    "/api/admin/rides/:rideId/manual-dispatch",
    requireAppCheck,
    requireAuth,
    requireAdmin,
    requireAdminScope({ portal: "anyroller", minTier: "financial_operator", permissions: ["manage_rides"], actionLabel: "manually dispatching rides" }),
    async (req, res) => {
    try {
      if (!db) return res.status(503).json({ error: "Database backend unavailable" });
      const caller = (req as any).user;
      const result = await executeAdminManualDispatchCommand({
        db,
        caller,
        rideId: req.params.rideId,
        driverId: req.body?.driverId,
        messagingClient: getFirebaseMessagingClient(),
      });
      res.json(result);
    } catch (error: any) {
      console.error("Admin Manual Dispatch Error:", error);
      sendHttpError(res, error, req);
    }
  });

  // Server-Authoritative Role-Filtered Admin AnyRoller Roster API (eliminates 100-user mixed truncation)
  app.get(
    "/api/admin/anyroller/users",
    requireAuth,
    requireAdmin,
    requireAdminScope({ portal: "anyroller", actionLabel: "listing AnyRoller users" }),
    async (req, res) => {
    try {
      if (!db) return res.status(503).json({ error: "Database backend unavailable" });
      const caller = (req as any).user;
      const role = req.query.role === "driver" ? "driver" : "rider";
      const search = typeof req.query.search === "string" ? req.query.search : undefined;
      const limit = req.query.limit !== undefined ? Number(req.query.limit) : undefined;
      const result = await executeListAnyRollerUsersCommand({
        db,
        caller,
        role,
        search,
        limit,
      });
      res.json(result);
    } catch (error: any) {
      console.error("List AnyRoller Users Error:", error);
      sendHttpError(res, error, req);
    }
  });

  // Server-Authoritative Super-Admin AnyRoller Account Deletion (purges users, public_profiles, live_tracking, driver_status, Auth + audit)
  app.post(
    "/api/admin/anyroller/users/:userId/delete",
    requireAuth,
    requireAdmin,
    requireAdminTier("super_admin", "deleting AnyRoller user accounts"),
    requireAdminScope({ portal: "anyroller", minTier: "super_admin", actionLabel: "deleting AnyRoller user accounts" }),
    async (req, res) => {
      try {
        if (!db) return res.status(503).json({ error: "Database backend unavailable" });
        const caller = (req as any).user;
        const result = await executeDeleteAnyRollerUserCommand({
          db,
          authClient: admin.auth(),
          caller,
          targetUid: req.params.userId,
          reason: typeof req.body?.reason === "string" ? req.body.reason : undefined,
        });
        res.json(result);
      } catch (error: any) {
        console.error("Delete AnyRoller User Error:", error);
        sendHttpError(res, error, req);
      }
    }
  );

  // Server-Authoritative Direct-to-Driver Taxi Payment (V8.3 Task 35-C Recipient Integrity)
  app.post("/api/rides/create-trip-payment", requireAppCheck, requireAuth, paymentLimiter, paymentAttemptAbuseLimiter, async (req, res) => {
    try {
      if (!db) {
        return res.status(503).json({ error: "Database backend unavailable" });
      }

      const caller = (req as any).user;
      let stripe: Stripe | null = null;
      try {
        stripe = getStripe();
      } catch (e) {
        if (process.env.NODE_ENV === "production" || process.env.ALLOW_MOCK_PAYMENTS !== "true") {
          console.error("Stripe is not configured in production. Refusing mock trip payment bypass.");
          return res.status(503).json({ error: "Trip payment processing is currently unavailable: Stripe gateway is unconfigured." });
        }
        console.warn("Stripe missing. Mocking Trip QR link for development testing.");
      }

      const appUrl = getAuthoritativeAppUrl();

      const result = await executeCreateTripPaymentCommand({
        db,
        caller,
        body: req.body || {},
        stripeClient: stripe,
        appUrl,
      });

      res.json({
        success: true,
        url: result.url,
        intentId: result.intentId,
        sessionId: result.sessionId,
        reused: result.reused === true,
        effectiveBaseFare: result.effectiveBaseFare,
        sanitizedTip: result.sanitizedTip,
        totalAmount: result.totalAmount,
        recoveredCashFeesGbp: result.recoveredCashFeesGbp || 0,
        processingFeeFloorTopUpGbp: result.processingFeeFloorTopUpGbp || 0,
      });
    } catch (error: any) {
      console.error("Trip Payment Creation Error:", error);
      sendHttpError(res, error, req);
    }
  });

  app.post("/api/rides/transition", requireAppCheck, requireAuth, generalLimiter, async (req, res) => {
    try {
      if (!db) return res.status(503).json({ error: "Database backend unavailable" });
      const caller = (req as any).user;
      const result: any = await executeTransitionRideCommand({
        db,
        caller,
        rideId: req.body?.rideId,
        action: req.body?.action,
        paidWaitSeconds: req.body?.paidWaitSeconds,
        currentStopIndex: req.body?.currentStopIndex,
        earlyCompletionReason: req.body?.earlyCompletionReason,
        liveEtaSeconds: req.body?.liveEtaSeconds,
        stackedDriverDelay: req.body?.stackedDriverDelay,
      });

      if (result?.success && result.passengerId) {
        const action = req.body?.action;
        const messaging = getFirebaseMessagingClient();
        if (action === "arrived") {
          void notifyRideCounterpartyPush({
            db,
            messagingClient: messaging,
            rideId: result.rideId,
            recipientId: result.passengerId,
            title: "Your Driver Has Arrived",
            body: "Your AnyRoller driver is waiting at the pickup point.",
            eventType: "ride_arrived",
            channelId: RIDE_UPDATES_CHANNEL_ID,
          });
        } else if (action === "in_progress") {
          void notifyRideCounterpartyPush({
            db,
            messagingClient: messaging,
            rideId: result.rideId,
            recipientId: result.passengerId,
            title: "Trip Started",
            body: "You are on your way. Have a safe journey!",
            eventType: "ride_started",
            channelId: RIDE_UPDATES_CHANNEL_ID,
          });
        } else if (action === "stop_progress") {
          void notifyRideCounterpartyPush({
            db,
            messagingClient: messaging,
            rideId: result.rideId,
            recipientId: result.passengerId,
            title: "Stop Completed",
            body: "Continuing onward to your next destination.",
            eventType: "ride_stop_progress",
            channelId: RIDE_UPDATES_CHANNEL_ID,
          });
        }
      }

      res.json(result);
    } catch (error: any) {
      console.error("Ride Transition Error:", error);
      sendHttpError(res, error, req);
    }
  });

  app.post("/api/rides/complete", requireAppCheck, requireAuth, paymentLimiter, async (req, res) => {
    try {
      if (!db) return res.status(503).json({ error: "Database backend unavailable" });
      const caller = (req as any).user;
      let stripe: Stripe | null = null;
      try {
        stripe = getStripe();
      } catch {
        stripe = null;
      }
      const appUrl = getAuthoritativeAppUrl();
      const result: any = await executeCompleteRideCommand({
        db,
        caller,
        rideId: req.body?.rideId,
        action: req.body?.action,
        paidWaitSeconds: req.body?.paidWaitSeconds,
        cashCollected: req.body?.cashCollected,
        forceComplete: req.body?.forceComplete === true,
        forceCompleteReason: req.body?.forceCompleteReason,
        earlyCompletionReason: req.body?.earlyCompletionReason,
        paymentUrl: req.body?.paymentUrl,
        checkoutSessionId: req.body?.checkoutSessionId || req.body?.sessionId || null,
        abandonmentFee: req.body?.abandonmentFee,
        stripeClient: stripe,
        appUrl,
      });

      if (result?.success && !result.idempotent) {
        const messaging = getFirebaseMessagingClient();
        const action = req.body?.action;
        const fareLabel = typeof result.totalFarePaid === "number" ? `£${result.totalFarePaid.toFixed(2)}` : "";
        if (result.status === "awaiting_payment" && result.passengerId) {
          void notifyRideCounterpartyPush({
            db,
            messagingClient: messaging,
            rideId: result.rideId,
            recipientId: result.passengerId,
            title: "Trip Finished — Payment Due",
            body: fareLabel
              ? `Your total fare is ${fareLabel}. Please complete payment.`
              : "Your trip is finished. Please complete payment.",
            eventType: "ride_payment_required",
            channelId: RIDE_UPDATES_CHANNEL_ID,
          });
        } else if (result.status === "awaiting_cash_confirm" && result.passengerId) {
          void notifyRideCounterpartyPush({
            db,
            messagingClient: messaging,
            rideId: result.rideId,
            recipientId: result.passengerId,
            title: "Confirm Cash Payment",
            body: "Your driver reported a cash balance difference. Please confirm in the app.",
            eventType: "ride_cash_confirm",
            channelId: RIDE_UPDATES_CHANNEL_ID,
          });
        } else if (result.status === "rider_abandoned" && result.passengerId) {
          void notifyRideCounterpartyPush({
            db,
            messagingClient: messaging,
            rideId: result.rideId,
            recipientId: result.passengerId,
            title: "Ride Marked Abandoned",
            body: "Your driver ended the ride as abandoned. View your receipt in AnyRoller.",
            eventType: "ride_abandoned",
            channelId: RIDE_UPDATES_CHANNEL_ID,
          });
        } else if (result.status === "completed") {
          const isPassengerTriggered =
            action === "cash_confirm_passenger" || action === "force_complete_passenger";
          if (isPassengerTriggered && result.assignedDriverId) {
            void notifyRideCounterpartyPush({
              db,
              messagingClient: messaging,
              rideId: result.rideId,
              recipientId: result.assignedDriverId,
              title: "Cash Balance Confirmed",
              body: "The passenger confirmed the cash payment. Your trip is now closed.",
              eventType: "ride_completed",
              channelId: RIDE_UPDATES_CHANNEL_ID,
            });
          } else if (!isPassengerTriggered && result.passengerId) {
            void notifyRideCounterpartyPush({
              db,
              messagingClient: messaging,
              rideId: result.rideId,
              recipientId: result.passengerId,
              title: "Trip Completed",
              body: fareLabel
                ? `Thanks for riding with AnyRoller! Final fare: ${fareLabel}.`
                : "Thanks for riding with AnyRoller!",
              eventType: "ride_completed",
              channelId: RIDE_UPDATES_CHANNEL_ID,
            });
          }
        }
        if (result.promotedRideId && result.promotedPassengerId) {
          void notifyRideCounterpartyPush({
            db,
            messagingClient: messaging,
            rideId: result.promotedRideId,
            recipientId: result.promotedPassengerId,
            title: "Your Driver Is Now On The Way!",
            body: "Your driver has finished their nearby drop-off and is now heading directly to your pickup.",
            eventType: "ride_stacked_promoted",
            channelId: RIDE_UPDATES_CHANNEL_ID,
          });
        }
      }

      res.json(result);
    } catch (error: any) {
      console.error("Ride Completion Error:", error);
      sendHttpError(res, error, req);
    }
  });

  // Live Stripe Checkout Session verification & reconciliation for QR rides (driver/passenger/admin)
  app.post("/api/rides/:rideId/verify-payment", requireAppCheck, requireAuth, paymentLimiter, async (req, res) => {
    try {
      if (!db) return res.status(503).json({ error: "Database backend unavailable" });
      const caller = (req as any).user;
      let stripe: Stripe | null = null;
      try {
        stripe = getStripe();
      } catch {
        stripe = null;
      }
      const result = await verifyAndSyncTripCheckoutPayment({
        db,
        caller,
        rideId: String(req.params?.rideId || ""),
        sessionId: typeof req.body?.sessionId === "string" ? req.body.sessionId : null,
        stripeClient: stripe,
      });
      res.json({ success: true, ...result });
    } catch (error: any) {
      console.error("Verify Ride Payment Error:", error);
      sendHttpError(res, error, req);
    }
  });

  // Public-safe non-PII receipt verification for /payment-success (supports guest QR camera scans)
  app.get("/api/rides/payment-session-status", generalLimiter, async (req, res) => {
    try {
      if (!db) return res.status(503).json({ error: "Database backend unavailable" });
      const rideId = String(req.query?.rideId || "").trim();
      const sessionId = String(req.query?.session_id || "").trim();
      if (!rideId || !sessionId || !sessionId.startsWith("cs_")) {
        return res.status(400).json({ error: "Valid rideId and session_id are required." });
      }
      let stripe: Stripe | null = null;
      try {
        stripe = getStripe();
      } catch {
        stripe = null;
      }
      const result = await verifyAndSyncTripCheckoutPayment({
        db,
        caller: null,
        rideId,
        sessionId,
        stripeClient: stripe,
        allowPublicReceiptLookup: true,
      });
      // Strictly strip all PII / internal identifiers for unauthenticated receipt display
      res.json({
        success: true,
        paid: result.paid === true,
        status: result.status,
        rideId: result.rideId,
        baseFareGbp: result.finalFare || 0,
        tipGbp: result.tipAmount || 0,
        totalFarePaidGbp: result.totalFarePaid || 0,
        paymentMethod: result.paymentMethod || "stripe_qr",
      });
    } catch (error: any) {
      console.error("Public Payment Session Status Error:", error);
      sendHttpError(res, error, req);
    }
  });

  // Authoritative Passenger Outstanding Balance Settlement Checkout (replaces broken Billing Portal redirect)
  app.post("/api/passenger/settle-pending-charges", requireAppCheck, requireAuth, paymentLimiter, paymentAttemptAbuseLimiter, async (req, res) => {
    try {
      if (!db) {
        return res.status(503).json({ error: "Database backend unavailable for balance settlement." });
      }
      const passengerId = (req as any).user.uid;
      const appUrl = getAuthoritativeAppUrl();
      let stripe: Stripe;
      try {
        stripe = getStripe();
      } catch {
        return res.status(503).json({
          error: "Balance settlement is currently unavailable: Stripe gateway is unconfigured.",
        });
      }
      const result = await createPassengerPendingChargesCheckout({
        db,
        passengerId,
        stripeClient: stripe,
        appUrl,
      });
      res.json({
        success: true,
        url: result.url,
        sessionId: result.sessionId,
        intentId: result.intentId,
        amountPence: result.amountPence,
      });
    } catch (error: any) {
      console.error("Passenger Balance Settlement Error:", error);
      sendHttpError(res, error, req);
    }
  });

  // Admin-Authoritative Ride Refund (Destination Charge reverse_transfer: true protection)
  app.post(
    "/api/admin/rides/:rideId/refund",
    requireAdmin,
    requireAdminTier("financial_operator", "issuing taxi ride refunds"),
    requireAdminScope({ portal: "anyroller", permissions: ["manage_payouts", "manage_rides"], actionLabel: "issuing taxi ride refunds" }),
    paymentLimiter,
    async (req, res) => {
    try {
      if (!db) return res.status(503).json({ error: "Database backend unavailable" });
      const caller = (req as any).user;
      let stripe: Stripe;
      try {
        stripe = getStripe();
      } catch {
        return res.status(503).json({ error: "Stripe gateway is unconfigured." });
      }
      const result = await refundTaxiRidePaymentCommand({
        db,
        caller,
        rideId: String(req.params?.rideId || ""),
        stripeClient: stripe,
        amountGbp: req.body?.amountGbp !== undefined ? Number(req.body.amountGbp) : undefined,
        reason: req.body?.reason,
        refundApplicationFee: req.body?.refundApplicationFee === true,
      });
      res.json(result);
    } catch (error: any) {
      console.error("Admin Ride Refund Error:", error);
      sendHttpError(res, error, req);
    }
  });

  // P1-2: Explicit server-authoritative ride offer decline (instant re-dispatch rollover)
  app.post("/api/rides/decline", requireAppCheck, requireAuth, generalLimiter, async (req, res) => {
    try {
      if (!db) return res.status(503).json({ error: "Database backend unavailable" });
      const caller = (req as any).user;
      const result = await executeDeclineRideOfferCommand({
        db,
        caller,
        rideId: req.body?.rideId,
      });

      // Instant Wave 2 / Wave 3 rollover without waiting for the 10s background cron!
      if (result.status === "pending") {
        void runFairnessDispatchForRide({
          db,
          rideId: result.rideId,
          messagingClient: getFirebaseMessagingClient(),
          force: true,
        }).catch(() => {});
      }

      res.json(result);
    } catch (error: any) {
      console.error("Ride Decline Error:", error);
      sendHttpError(res, error, req);
    }
  });

  // P1-4: Server-authoritative driver-to-passenger rating after ride completion
  app.post("/api/rides/rate-passenger", requireAppCheck, requireAuth, generalLimiter, async (req, res) => {
    try {
      if (!db) return res.status(503).json({ error: "Database backend unavailable" });
      const caller = (req as any).user;
      const result = await executeRatePassengerCommand({
        db,
        caller,
        rideId: req.body?.rideId,
        rating: req.body?.rating,
        tags: req.body?.tags,
        comment: req.body?.comment,
      });
      res.json(result);
    } catch (error: any) {
      console.error("Rate Passenger Error:", error);
      sendHttpError(res, error, req);
    }
  });

  // Server-authoritative passenger-to-driver rating after ride completion
  app.post("/api/rides/rate-driver", requireAppCheck, requireAuth, generalLimiter, async (req, res) => {
    try {
      if (!db) return res.status(503).json({ error: "Database backend unavailable" });
      const caller = (req as any).user;
      const result = await executeRateDriverCommand({
        db,
        caller,
        rideId: req.body?.rideId,
        rating: req.body?.rating,
        tags: req.body?.tags,
        comment: req.body?.comment,
      });
      res.json(result);
    } catch (error: any) {
      console.error("Rate Driver Error:", error);
      sendHttpError(res, error, req);
    }
  });

  // Server-authoritative driver compliance document upload submission
  app.post("/api/driver/documents/submit", requireAppCheck, requireAuth, generalLimiter, async (req, res) => {
    try {
      if (!db) return res.status(503).json({ error: "Database backend unavailable" });
      const caller = (req as any).user;
      const result = await submitDriverComplianceDocumentCommand({
        db,
        caller,
        docType: req.body?.docType,
        fileUrl: req.body?.fileUrl,
        fileName: req.body?.fileName,
        expiryDate: req.body?.expiryDate,
      });
      res.json(result);
    } catch (error: any) {
      console.error("Driver Document Submit Error:", error);
      sendHttpError(res, error, req);
    }
  });

  // Admin-authoritative driver compliance document approval / rejection
  app.post(
    "/api/admin/driver-documents/review",
    requireAdmin,
    requireAdminTier("financial_operator", "reviewing driver compliance documents"),
    requireAdminScope({ portal: "anyroller", permissions: ["manage_drivers"], actionLabel: "reviewing driver compliance documents" }),
    generalLimiter,
    async (req, res) => {
      try {
        if (!db) return res.status(503).json({ error: "Database backend unavailable" });
        const caller = (req as any).user;
        const result = await reviewDriverComplianceDocumentCommand({
          db,
          caller,
          driverId: req.body?.driverId,
          docType: req.body?.docType,
          decision: req.body?.decision,
          rejectionReason: req.body?.rejectionReason,
          expiryDate: req.body?.expiryDate,
        });
        res.json(result);
      } catch (error: any) {
        console.error("Driver Document Review Error:", error);
        sendHttpError(res, error, req);
      }
    }
  );

  app.post("/api/rides/cancel", requireAppCheck, requireAuth, generalLimiter, async (req, res) => {
    try {
      if (!db) return res.status(503).json({ error: "Database backend unavailable" });
      const caller = (req as any).user;
      const result: any = await executeCancelRideCommand({
        db,
        caller,
        rideId: req.body?.rideId,
        cancelledBy: req.body?.cancelledBy,
        reason: typeof req.body?.reason === "string" ? req.body.reason : undefined,
      });

      if (result?.success && !result.alreadyCancelled) {
        const messaging = getFirebaseMessagingClient();
        if (result.cancelledBy === "passenger" && result.assignedDriverId) {
          void notifyRideCounterpartyPush({
            db,
            messagingClient: messaging,
            rideId: result.rideId,
            recipientId: result.assignedDriverId,
            title: "Ride Cancelled by Passenger",
            body: "The passenger cancelled your assigned ride.",
            eventType: "ride_cancelled",
            channelId: RIDE_UPDATES_CHANNEL_ID,
            extraData: { cancelledBy: "passenger" },
          });
        } else if (result.cancelledBy === "driver" && result.passengerId) {
          void notifyRideCounterpartyPush({
            db,
            messagingClient: messaging,
            rideId: result.rideId,
            recipientId: result.passengerId,
            title: "Ride Cancelled by Driver",
            body: "Your assigned driver cancelled the ride. Please request another driver.",
            eventType: "ride_cancelled",
            channelId: RIDE_UPDATES_CHANNEL_ID,
            extraData: { cancelledBy: "driver" },
          });
        } else if (result.cancelledBy === "admin") {
          if (result.assignedDriverId) {
            void notifyRideCounterpartyPush({
              db,
              messagingClient: messaging,
              rideId: result.rideId,
              recipientId: result.assignedDriverId,
              title: "Ride Cancelled",
              body: "This ride was cancelled by support.",
              eventType: "ride_cancelled",
              channelId: RIDE_UPDATES_CHANNEL_ID,
              extraData: { cancelledBy: "admin" },
            });
          }
          if (result.passengerId) {
            void notifyRideCounterpartyPush({
              db,
              messagingClient: messaging,
              rideId: result.rideId,
              recipientId: result.passengerId,
              title: "Ride Cancelled",
              body: "This ride was cancelled by support.",
              eventType: "ride_cancelled",
              channelId: RIDE_UPDATES_CHANNEL_ID,
              extraData: { cancelledBy: "admin" },
            });
          }
        }
        if (result.promotedRideId && result.promotedPassengerId) {
          void notifyRideCounterpartyPush({
            db,
            messagingClient: messaging,
            rideId: result.promotedRideId,
            recipientId: result.promotedPassengerId,
            title: "Your Driver Is Now On The Way!",
            body: "Your driver is now free and heading directly to your pickup.",
            eventType: "ride_stacked_promoted",
            channelId: RIDE_UPDATES_CHANNEL_ID,
          });
        }
      }

      res.json(result);
    } catch (error: any) {
      console.error("Ride Cancel Error:", error);
      sendHttpError(res, error, req);
    }
  });

  app.post("/api/driver/metrics/heartbeat", requireAppCheck, requireAuth, generalLimiter, async (req, res) => {
    try {
      if (!db) return res.status(503).json({ error: "Database backend unavailable" });
      const caller = (req as any).user;
      const result = await recordDriverOnlineHeartbeat({ db, caller });
      res.json(result);
    } catch (error: any) {
      console.error("Driver Metrics Heartbeat Error:", error);
      sendHttpError(res, error, req);
    }
  });
  
  app.post("/api/driver/stripe-payout/:driverId", requireAppCheck, requireAuth, paymentLimiter, paymentAttemptAbuseLimiter, async (req, res) => {
    try {
      const { driverId } = req.params;
      const { amount } = req.body; // Optional amount
      const user = (req as any).user;

      // Enforce authorization with admin bypass
      assertResourceOwner(user, driverId);

      if (!db) throw new BadRequestError("Database not connected");

      const idempotencyKey = (req.headers["x-idempotency-key"] as string) || 
        (req.headers["idempotency-key"] as string) || 
        req.body.idempotencyKey;

      if (!idempotencyKey || typeof idempotencyKey !== "string" || idempotencyKey.trim().length === 0) {
        throw new BadRequestError("Idempotency-Key header is required for payout operations.");
      }

      // Resolve the payout destination before checking/replaying the idempotency key.
      // A driver reconnecting Stripe must not replay a payout bound to the previous account.
      const driverDoc = await db.collection("users").doc(driverId).get();
      if (!driverDoc.exists) throw new BadRequestError("Driver not found");

      const stripeAccountId = driverDoc.data()?.stripeAccountId;
      if (typeof stripeAccountId !== "string" || stripeAccountId.trim() === "") {
        throw new BadRequestError("No Stripe account connected");
      }

      const hasFixedAmount = amount !== undefined && amount !== null && amount !== "";
      const requestedAmountPence = hasFixedAmount ? Math.round(Number(amount) * 100) : null;
      if (hasFixedAmount && (!Number.isSafeInteger(requestedAmountPence) || requestedAmountPence! <= 0)) {
        throw new BadRequestError("Invalid payout amount. Must be a positive amount in pounds.");
      }

      const { result, wasReplayed } = await PaymentLedgerEngine.executeIdempotentOperation(
        db,
        idempotencyKey,
        "DRIVER_STRIPE_PAYOUT",
        {
          version: 1,
          driverId,
          stripeAccountId,
          currency: "gbp",
          amountMode: hasFixedAmount ? "fixed" : "full_available_balance",
          amountPence: requestedAmountPence,
        },
        async () => {
          const stripe = getStripe();

          // Get available balance first
          const balance = await stripe.balance.retrieve({
            stripeAccount: stripeAccountId,
          });

          const available = balance.available.find(b => b.currency === 'gbp')?.amount || 0;

          if (available <= 0) {
            throw new BadRequestError("No available balance for payout");
          }

          // Create a payout
          const payoutAmount = hasFixedAmount
            ? requestedAmountPence!
            : available; // Default to full available balance

          if (!Number.isSafeInteger(payoutAmount) || payoutAmount <= 0) {
            throw new BadRequestError("Invalid payout amount. Must be a positive number.");
          }

          if (payoutAmount > available) {
            throw new BadRequestError(`Requested payout (£${(payoutAmount / 100).toFixed(2)}) exceeds available balance (£${(available / 100).toFixed(2)})`);
          }
          
          const payout = await stripe.payouts.create({
            amount: payoutAmount,
            currency: 'gbp',
          }, {
            stripeAccount: stripeAccountId,
            idempotencyKey: `stripe_payout_${idempotencyKey}`
          });

          await domainEvents.dispatch("DRIVER_PAYOUT_INITIATED", payout.id, driverId, {
            amount: payoutAmount,
            currency: 'gbp',
            initiatedByUid: user.uid,
            initiatedByEmail: user.email || "",
            isAdminOverride: user.uid !== driverId,
          }, idempotencyKey, db);

          // AT-ADMIN-AUDIT-02: Persist initiating admin context for manual admin-triggered payouts
          if (user.uid !== driverId) {
            const nowIso = new Date().toISOString();
            const auditReason = typeof req.body?.reason === "string" && req.body.reason.trim()
              ? req.body.reason.trim()
              : "Admin manual driver Stripe payout";
            await db.collection("driver_payout_batches").doc(`manual_${payout.id}`).set({
              batchId: `manual_${payout.id}`,
              payoutId: payout.id,
              driverId,
              stripeAccountId,
              amountPence: payoutAmount,
              currency: "gbp",
              initiatedByUid: user.uid,
              initiatedByEmail: user.email || "",
              triggerSource: "manual_admin",
              reason: auditReason,
              initiatedAt: nowIso,
              status: "completed",
            });
            await db.collection("admin_audit_logs").add({
              action: "MANUAL_DRIVER_STRIPE_PAYOUT",
              adminUid: user.uid,
              adminEmail: user.email || "",
              targetDriverId: driverId,
              payoutId: payout.id,
              amountPence: payoutAmount,
              reason: auditReason,
              timestamp: nowIso,
            });
          }

          return { success: true, payout };
        }
      );

      res.json({ ...result, replayed: wasReplayed });
    } catch (error: any) {
      console.error("Stripe Payout Error:", error);
      sendHttpError(res, error, req);
    }
  });

  app.get("/api/driver/stripe-balance/:driverId", requireAuth, async (req, res) => {
    try {
      const { driverId } = req.params;
      const user = (req as any).user;
      const allowMockPayments = process.env.NODE_ENV !== "production" && process.env.ALLOW_MOCK_PAYMENTS === "true";

      assertResourceOwner(user, driverId);

      if (!db) {
        if (allowMockPayments) return res.json({ available: 0, pending: 0, currency: "gbp", mock: true });
        return res.status(503).json({ error: "Database backend unavailable" });
      }

      let driverDoc;
      try {
        driverDoc = await db.collection("users").doc(driverId).get();
      } catch (dbErr) {
        if (allowMockPayments) return res.json({ available: 0, pending: 0, currency: "gbp", mock: true });
        return res.status(503).json({ error: "Unable to load driver account details" });
      }

      if (!driverDoc.exists) return res.status(404).json({ error: "Driver not found" });

      const stripeAccountId = driverDoc.data()?.stripeAccountId;
      if (!stripeAccountId) return res.status(400).json({ error: "No Stripe account connected" });

      let stripe;
      try {
        stripe = getStripe();
      } catch {
        if (allowMockPayments) return res.json({ available: 0, pending: 0, currency: "gbp", mock: true });
        return res.status(503).json({ error: "Stripe gateway is currently unavailable" });
      }

      const balance = await stripe.balance.retrieve({
        stripeAccount: stripeAccountId,
      });

      const available = balance.available.find(b => b.currency === 'gbp')?.amount || 0;
      const pending = balance.pending.find(b => b.currency === 'gbp')?.amount || 0;

      res.json({
        available: available / 100,
        pending: pending / 100,
        currency: 'gbp'
      });
    } catch (error: any) {
      console.error("Stripe Balance Error:", error);
      sendHttpError(res, error, req);
    }
  });

  // =========================================================================
  // PUBLIC JOB CARD PROJECTION SYNCHRONIZATION
  // =========================================================================
  app.post("/api/admin/sync-public-job-cards", requireAdmin, requireAdminTier("financial_operator", "syncing public job cards projection"), async (req, res) => {
    try {
      if (!db) {
        return res.status(503).json({ error: "Database service unavailable" });
      }

      const result = await backfillPublicJobCards(db);
      res.json({ success: true, ...result });
    } catch (error: any) {
      console.error("Sync Public Job Cards Error:", error);
      sendHttpError(res, error, req);
    }
  });

  app.post("/api/jobs/:id/sync-public-card", requireAuth, async (req, res) => {
    try {
      const { id } = req.params;
      const user = (req as any).user;

      if (!db) {
        return res.status(503).json({ error: "Database service unavailable" });
      }

      const jobDoc = await db.collection("jobs").doc(id).get();
      if (!jobDoc.exists) {
        throw new NotFoundError("Job not found");
      }

      const data = jobDoc.data()!;
      const isOwner = data.homeownerId === user.uid || data.userId === user.uid;
      const isAdmin = await checkIsAdmin(user);
      if (!isOwner && !isAdmin) {
        throw new ForbiddenError("Unauthorized to sync this job projection.");
      }

      const isActive =
        ["posted", "quoting", "in_bidding", "open"].includes(String(data.status || "").toLowerCase()) &&
        !data.clientDeleted &&
        !isDirectJob(data);
      if (isActive) {
        const publicCard = sanitizeJobToPublicCard(id, data);
        await db.collection("public_job_cards").doc(id).set(publicCard, { merge: true });
      } else {
        await db.collection("public_job_cards").doc(id).delete();
      }

      res.json({ success: true, id, status: data.status });
    } catch (error: any) {
      console.error("Sync Single Public Job Card Error:", error);
      sendHttpError(res, error, req);
    }
  });

  // =========================================================================
  // PUBLIC PROPERTY PROJECTION SYNCHRONIZATION
  // =========================================================================
  app.post("/api/admin/sync-public-properties", requireAdmin, requireAdminTier("financial_operator", "syncing public properties projection"), async (req, res) => {
    try {
      if (!db) {
        return res.status(503).json({ error: "Database service unavailable" });
      }

      const result = await backfillPublicProperties(db);
      res.json({ success: true, ...result });
    } catch (error: any) {
      console.error("Sync Public Properties Error:", error);
      sendHttpError(res, error, req);
    }
  });

  // Server-authoritative Property CRUD & Ownership Transfer routes with Gotham door-quota enforcement
  registerPropertyQuotaRoutes(app, {
    getDb: () => db,
    requireAuth,
    paymentLimiter,
    getStripe,
    checkIsAdmin,
  });

  // AT-PASS-02 & AT-PASS-07: Canonical Public QR Passport & Buyer Pack Snapshot Endpoint
  app.get("/api/properties/:id/public-passport", generalLimiter, async (req, res) => {
    try {
      if (!db) {
        return res.status(503).json({ error: "Database service unavailable" });
      }
      const propertyId = String(req.params.id || "").trim();
      if (!propertyId) throw new BadRequestError("Property ID is required.");

      const propDoc = await db.collection("properties").doc(propertyId).get();
      if (!propDoc.exists) {
        throw new NotFoundError("Property passport not found.");
      }
      const propData = propDoc.data() || {};

      // Allow authenticated owner/admin to preview even before public consent; otherwise require explicit publicConsent === true
      let isOwnerOrAdmin = false;
      const authHeader = req.headers.authorization;
      if (authHeader && authHeader.startsWith("Bearer ")) {
        try {
          const decoded = await verifyTokenSafely(authHeader.split("Bearer ")[1]);
          if (decoded?.uid) {
            const ownerMatch = propData.ownerId === decoded.uid || propData.userId === decoded.uid || propData.landlordId === decoded.uid;
            isOwnerOrAdmin = ownerMatch || (await checkIsAdmin(decoded));
          }
        } catch {
          isOwnerOrAdmin = false;
        }
      }

      const isConsentedPublic = isPropertyEligibleForPublicPassport(propData);
      if (!isConsentedPublic && !isOwnerOrAdmin) {
        return res.status(403).json({ error: "This property passport is private or public sharing consent has not been granted." });
      }

      const [passportSnap, publicPropSnap] = await Promise.all([
        db.collection("property_passports").doc(propertyId).get(),
        db.collection("public_properties").doc(propertyId).get(),
      ]);

      const canonicalPassport = passportSnap.exists ? (passportSnap.data() || null) : null;
      const sanitizedProperty = publicPropSnap.exists
        ? { id: propertyId, ...(publicPropSnap.data() || {}) }
        : sanitizePropertyToPublicPassport(propertyId, propData);

      // Load completed public jobs associated with this property without exposing private homeowner PII
      let completedJobs: any[] = [];
      try {
        const jobsSnap = await db.collection("public_job_cards").where("propertyId", "==", propertyId).limit(50).get();
        completedJobs = jobsSnap.docs
          .map((d: any) => ({ id: d.id, ...(d.data() || {}) }))
          .filter((j: any) => String(j.status || "").toLowerCase() === "completed");
      } catch {
        completedJobs = [];
      }

      return res.json({
        success: true,
        property: sanitizedProperty,
        canonicalPassport,
        provenance: canonicalPassport
          ? {
              snapshotId: canonicalPassport.snapshotId || canonicalPassport.latestSnapshotId || canonicalPassport.id || propertyId,
              schemaVersion: canonicalPassport.schemaVersion || "v8.2-passport-v1",
              pipelineVersion: canonicalPassport.pipelineVersion || "v8.2.0",
              contentHash: canonicalPassport.contentHash || canonicalPassport.provenance?.contentHash || null,
              generatedAt: canonicalPassport.generatedAt || canonicalPassport.updatedAt || null,
              evidenceCount: Array.isArray(canonicalPassport.provenance?.evidenceIds)
                ? canonicalPassport.provenance.evidenceIds.length
                : 0,
            }
          : null,
        completedJobs,
      });
    } catch (error: any) {
      console.error("Get Public Property Passport Error:", error);
      sendHttpError(res, error, req);
    }
  });

  app.post("/api/properties/:id/sync-public-passport", requireAuth, async (req, res) => {
    try {
      const { id } = req.params;
      const user = (req as any).user;

      if (!db) {
        return res.status(503).json({ error: "Database service unavailable" });
      }

      const propRef = db.collection("properties").doc(id);
      const propDoc = await propRef.get();
      if (!propDoc.exists) {
        throw new NotFoundError("Property not found");
      }

      const existing = propDoc.data()!;
      const isOwner = existing.ownerId === user.uid || existing.userId === user.uid || existing.landlordId === user.uid;
      const isAdmin = await checkIsAdmin(user);
      if (!isOwner && !isAdmin) {
        throw new ForbiddenError("Unauthorized to sync this property passport projection.");
      }

      // Allow owner/admin to explicitly toggle public sharing consent atomically in this endpoint
      const body = req.body || {};
      const nextIsPublic = typeof body.isPublicPassport === "boolean" ? body.isPublicPassport : existing.isPublicPassport === true;
      const nextConsent = typeof body.publicConsent === "boolean" ? body.publicConsent : existing.publicConsent === true;

      const updatedData = {
        ...existing,
        isPublicPassport: nextIsPublic,
        publicConsent: nextConsent,
      };

      if (typeof body.isPublicPassport === "boolean" || typeof body.publicConsent === "boolean") {
        await propRef.update({
          isPublicPassport: nextIsPublic,
          publicConsent: nextConsent,
          publicConsentUpdatedAt: new Date().toISOString(),
          publicConsentUpdatedBy: user.uid,
          updatedAt: new Date().toISOString(),
        });
      }

      // AT-PASS-07 & AT-PROP-08: Require explicit affirmative isPublicPassport === true && publicConsent === true
      const published = isPropertyEligibleForPublicPassport(updatedData);
      if (published) {
        const publicPassport = sanitizePropertyToPublicPassport(id, updatedData);
        await db.collection("public_properties").doc(id).set(publicPassport, { merge: true });
      } else {
        await db.collection("public_properties").doc(id).delete();
      }

      res.json({
        success: true,
        id,
        status: (updatedData as Record<string, any>).status || "active",
        published,
        isPublicPassport: nextIsPublic,
        publicConsent: nextConsent,
      });
    } catch (error: any) {
      console.error("Sync Single Public Property Passport Error:", error);
      sendHttpError(res, error, req);
    }
  });

  // Privacy-safe property context lookup for Tenant Repair Portal links (/tenant-report?propertyId=...)
  app.get("/api/properties/:id/tenant-context", generalLimiter, async (req, res) => {
    try {
      if (!db) {
        return res.status(503).json({ error: "Database service unavailable" });
      }
      const propertyId = String(req.params.id || "").trim();
      if (!propertyId || propertyId === "manual") {
        throw new BadRequestError("Valid Property ID is required.");
      }
      const propDoc = await db.collection("properties").doc(propertyId).get();
      if (!propDoc.exists) {
        throw new NotFoundError("Property not found.");
      }
      const propData = propDoc.data() || {};
      const expectedToken = typeof propData.tenantReportToken === "string" ? propData.tenantReportToken.trim() : "";
      if (expectedToken) {
        const providedToken = typeof req.query.token === "string" ? req.query.token.trim() : "";
        const expectedBuf = Buffer.from(expectedToken, "utf8");
        const providedBuf = Buffer.from(providedToken, "utf8");
        if (expectedBuf.length !== providedBuf.length || !crypto.timingSafeEqual(expectedBuf, providedBuf)) {
          return res.status(403).json({ error: "Invalid or missing tenant report access token." });
        }
      }
      const context = sanitizePropertyTenantContext(propDoc.id, propData);
      return res.json({ success: true, property: context });
    } catch (error: any) {
      console.error("Get Tenant Property Context Error:", error);
      sendHttpError(res, error, req);
    }
  });

  // AT-TENANT-02: Server-authoritative tenant issue creation deriving landlordOwnerId from authoritative property doc
  app.post("/api/tenant-issues", tenantIssueLimiter, async (req, res) => {
    try {
      if (!db) {
        return res.status(503).json({ error: "Database service unavailable" });
      }
      const body = req.body || {};
      const rawPropertyId = typeof body.propertyId === "string" ? body.propertyId.trim().slice(0, 128) : "";

      let reporterUid: string | null = null;
      const authHeader = req.headers.authorization;
      if (authHeader && authHeader.startsWith("Bearer ")) {
        try {
          const decoded = await verifyTokenSafely(authHeader.split("Bearer ")[1]);
          reporterUid = decoded?.uid || null;
        } catch {
          reporterUid = null;
        }
      }

      let linkedPropDoc: { id: string; data: Record<string, any> } | null = null;
      if (rawPropertyId && rawPropertyId !== "manual") {
        const propDoc = await db.collection("properties").doc(rawPropertyId).get();
        if (!propDoc.exists) {
          throw new NotFoundError("Referenced property was not found.");
        }
        const propData = propDoc.data() || {};
        const expectedToken = typeof propData.tenantReportToken === "string" ? propData.tenantReportToken.trim() : "";
        if (expectedToken && reporterUid !== propData.ownerId) {
          const providedToken = String(body.token || body.tenantReportToken || req.query.token || "").trim();
          const expectedBuf = Buffer.from(expectedToken, "utf8");
          const providedBuf = Buffer.from(providedToken, "utf8");
          if (expectedBuf.length !== providedBuf.length || !crypto.timingSafeEqual(expectedBuf, providedBuf)) {
            return res.status(403).json({ error: "Invalid or missing tenant report access token." });
          }
        }
        linkedPropDoc = { id: propDoc.id, data: propData };
      }

      let resolved;
      try {
        resolved = resolveTenantIssueCreationPayload(body, linkedPropDoc);
      } catch (err: any) {
        if (err instanceof TenantIssueValidationError) {
          throw new BadRequestError(err.message);
        }
        throw err;
      }

      const nowIso = new Date().toISOString();
      const docRef = await db.collection("tenant_issues").add({
        propertyId: resolved.propertyId,
        propertyName: resolved.propertyName,
        address: resolved.address,
        postcode: resolved.postcode,
        landlordOwnerId: resolved.landlordOwnerId,
        reporterUid,
        tenantName: resolved.tenantName,
        tenantPhone: resolved.tenantPhone,
        tenantEmail: resolved.tenantEmail,
        flatUnit: resolved.flatUnit,
        category: resolved.category,
        urgency: resolved.urgency,
        title: resolved.title,
        description: resolved.description,
        status: "open",
        createdAt: nowIso,
        updatedAt: nowIso,
      });

      if (resolved.landlordOwnerId) {
        try {
          await db.collection("notifications").add({
            userId: resolved.landlordOwnerId,
            title: `New ${resolved.urgency.toUpperCase()} Tenant Repair Report`,
            message: `${resolved.tenantName} reported "${resolved.title}" at ${resolved.propertyName}.`,
            type: "tenant_issue",
            propertyId: resolved.propertyId,
            issueId: docRef.id,
            link: "/portfolio",
            read: false,
            createdAt: nowIso,
          });
        } catch {
          // Non-fatal
        }
      }

      return res.status(201).json({
        success: true,
        id: docRef.id,
        propertyId: resolved.propertyId,
        linkedToLandlord: resolved.linkedToLandlord,
        status: "open",
      });
    } catch (error: any) {
      console.error("Create Tenant Issue Error:", error);
      sendHttpError(res, error, req);
    }
  });

  // AT-PROFILE-02 / Phase C17: Server-authoritative Profile Coach acknowledgment, dismissal & demand-gap endpoints
  app.get("/api/profile/coach/state", requireAuth, async (req, res) => {
    try {
      if (!db) return res.status(503).json({ error: "Database service unavailable" });
      const uid = String((req as any).user?.uid || "");
      const [stateSnap, agentSettingsSnap] = await Promise.all([
        db.collection("users").doc(uid).collection("profile_coach_state").doc("current").get(),
        db.collection("platform_settings").doc("ai_agent_ecosystem").get().catch(() => null),
      ]);
      const data = stateSnap.exists ? (stateSnap.data() || {}) : {};
      const agentData = agentSettingsSnap?.exists ? (agentSettingsSnap.data() || {}) : {};
      const coachEnabled = agentData.profileOptimizationCoachEnabled !== false;
      const state = {
        acknowledgedSuggestionIds: Array.isArray(data.acknowledgedSuggestionIds) ? data.acknowledgedSuggestionIds : [],
        dismissedSuggestionIds: Array.isArray(data.dismissedSuggestionIds) ? data.dismissedSuggestionIds : [],
        lastNotifiedAt: data.lastNotifiedAt || null,
        lastAuditedAt: data.lastAuditedAt || null,
        lastHealthScore: typeof data.lastHealthScore === "number" ? data.lastHealthScore : null,
        coachEnabled,
      };
      return res.json({
        success: true,
        coachEnabled,
        ...state,
        state,
      });
    } catch (error: any) {
      sendHttpError(res, error, req);
    }
  });

  app.post("/api/profile/coach/acknowledge", requireAuth, async (req, res) => {
    try {
      if (!db) return res.status(503).json({ error: "Database service unavailable" });
      const uid = String((req as any).user?.uid || "");
      const { suggestionId, action = "acknowledge", auditSummary, healthScore, notified } = req.body || {};
      const allowedActions = new Set(["acknowledge", "dismiss", "record_audit", "record_notification", "reset_dismissed"]);
      if (typeof action !== "string" || !allowedActions.has(action)) {
        throw new BadRequestError("Invalid coach action.");
      }

      const cleanId = typeof suggestionId === "string" ? suggestionId.trim().slice(0, 120) : "";
      if (
        !cleanId &&
        action !== "record_audit" &&
        action !== "record_notification" &&
        action !== "reset_dismissed"
      ) {
        throw new BadRequestError("suggestionId is required.");
      }

      const parsedHealthScore =
        typeof healthScore === "number" && Number.isFinite(healthScore)
          ? Math.max(0, Math.min(100, Math.round(healthScore)))
          : null;

      const stateRef = db.collection("users").doc(uid).collection("profile_coach_state").doc("current");
      const nowIso = new Date().toISOString();
      let nextState: any = null;

      await db.runTransaction(async (tx: any) => {
        const snap = await tx.get(stateRef);
        const existing = snap.exists ? (snap.data() || {}) : {};
        const ackSet = new Set<string>(Array.isArray(existing.acknowledgedSuggestionIds) ? existing.acknowledgedSuggestionIds : []);
        const dismissSet = new Set<string>(Array.isArray(existing.dismissedSuggestionIds) ? existing.dismissedSuggestionIds : []);

        if (action === "reset_dismissed") {
          for (const dismissedId of dismissSet) {
            ackSet.delete(dismissedId);
          }
          dismissSet.clear();
        } else if (cleanId) {
          if (action === "dismiss") {
            dismissSet.add(cleanId);
          } else if (action === "acknowledge") {
            ackSet.add(cleanId);
            dismissSet.delete(cleanId);
          }
        }

        const shouldStampNotified = action === "record_notification" || notified === true;
        nextState = {
          acknowledgedSuggestionIds: Array.from(ackSet).slice(0, 200),
          dismissedSuggestionIds: Array.from(dismissSet).slice(0, 200),
          lastAuditedAt: action === "record_audit" ? nowIso : (existing.lastAuditedAt || nowIso),
          lastNotifiedAt: shouldStampNotified ? nowIso : (existing.lastNotifiedAt || null),
          lastAuditSummary: typeof auditSummary === "string" ? auditSummary.slice(0, 300) : (existing.lastAuditSummary || null),
          lastHealthScore: parsedHealthScore !== null ? parsedHealthScore : (typeof existing.lastHealthScore === "number" ? existing.lastHealthScore : null),
          updatedAt: nowIso,
        };
        tx.set(stateRef, nextState, { merge: true });
      });

      return res.json({ success: true, ...nextState, state: nextState });
    } catch (error: any) {
      console.error("Profile Coach Acknowledge Error:", error);
      sendHttpError(res, error, req);
    }
  });

  // Phase C17: PII-free aggregated local search demand gaps for authenticated traders' Profile Coach
  app.get("/api/profile/coach/demand-gaps", requireAuth, generalLimiter, async (req, res) => {
    try {
      if (!db) return res.status(503).json({ error: "Database service unavailable" });
      const rawLimit = Number(req.query?.limit);
      const maxItems = Number.isFinite(rawLimit) ? Math.max(1, Math.min(30, Math.round(rawLimit))) : 25;

      const snap = await db.collection("unmatched_search_telemetry").limit(60).get();
      const items: Array<{
        id: string;
        query: string;
        normalizedQuery: string;
        searchCount: number;
        postcodeArea?: string;
        suggestedCategory?: string;
        suggestedTrade?: string;
        gapType: "unmatched_category" | "no_traders_found";
      }> = [];

      snap.forEach((docSnap: any) => {
        const data = docSnap.data() || {};
        if (String(data.status || "").toLowerCase() === "ignored") return;
        const query = String(data.query || "").trim().slice(0, 80);
        if (query.length < 3) return;
        const count = Number(data.searchCount);
        items.push({
          id: docSnap.id,
          query,
          normalizedQuery: String(data.normalizedQuery || docSnap.id).trim().toLowerCase().slice(0, 60),
          searchCount: Number.isFinite(count) && count >= 1 ? Math.round(count) : 1,
          ...(typeof data.postcodeArea === "string" && data.postcodeArea.trim()
            ? { postcodeArea: data.postcodeArea.trim().toUpperCase().slice(0, 8) }
            : {}),
          ...(typeof data.suggestedCategory === "string" && data.suggestedCategory.trim()
            ? { suggestedCategory: data.suggestedCategory.trim().slice(0, 80) }
            : {}),
          ...(typeof data.suggestedTrade === "string" && data.suggestedTrade.trim()
            ? { suggestedTrade: data.suggestedTrade.trim().slice(0, 80) }
            : {}),
          gapType: data.gapType === "no_traders_found" ? "no_traders_found" : "unmatched_category",
        });
      });

      items.sort((a, b) => b.searchCount - a.searchCount);
      return res.json({ success: true, items: items.slice(0, maxItems) });
    } catch (error: any) {
      console.error("Profile Coach Demand Gaps Error:", error);
      sendHttpError(res, error, req);
    }
  });

  // AT-ACCOUNT-03: Atomic Admin Trader Verification & Public Discovery Sync
  app.post("/api/admin/traders/:uid/verify", requireAdmin, requireAdminTier("financial_operator", "verifying trader accounts"), requireAdminScope({ portal: "anytrader", permissions: ["manage_users"], actionLabel: "verifying trader accounts" }), async (req, res) => {
    try {
      if (!db) return res.status(503).json({ error: "Database service unavailable" });
      const targetUid = String(req.params.uid || "").trim();
      const adminUser = (req as any).user;
      const { status, reason } = req.body || {};
      const result = await verifyTraderAccountWithProjection({
        db,
        adminUid: adminUser.uid,
        adminEmail: adminUser.email || undefined,
        targetUid,
        verificationStatus: status,
        reason: typeof reason === "string" ? reason.slice(0, 300) : undefined,
      });
      return res.json(result);
    } catch (error: any) {
      console.error("Admin Verify Trader Error:", error);
      sendHttpError(res, error, req);
    }
  });

  // AT-ACCOUNT-04: Atomic Admin Verification Document Review & Public Discovery Sync
  app.post(
    "/api/admin/traders/:uid/documents/review",
    requireAdmin,
    requireAdminTier("financial_operator", "reviewing trader verification documents"),
    requireAdminScope({ portal: "anytrader", permissions: ["manage_users"], actionLabel: "reviewing trader verification documents" }),
    async (req, res) => {
    try {
      if (!db) return res.status(503).json({ error: "Database service unavailable" });
      const targetUid = String(req.params.uid || "").trim();
      const adminUser = (req as any).user;
      const { docType, decision, reason } = req.body || {};
      const result = await reviewTraderVerificationDocument({
        db,
        adminUid: adminUser.uid,
        adminEmail: adminUser.email || undefined,
        targetUid,
        docType,
        decision,
        reason: typeof reason === "string" ? reason.slice(0, 300) : undefined,
      });
      return res.json(result);
    } catch (error: any) {
      console.error("Admin Review Verification Document Error:", error);
      sendHttpError(res, error, req);
    }
  });

  // Phase 6 (P6-02): Audited Server Persistence for Admin AI Smart KYC Document Analysis
  app.post(
    "/api/admin/traders/:uid/documents/ai-analysis",
    requireAdmin,
    requireAdminTier("financial_operator", "saving AI KYC document analysis"),
    requireAdminScope({ portal: "anytrader", permissions: ["manage_users"], actionLabel: "saving AI KYC document analysis" }),
    async (req, res) => {
      try {
        if (!db) return res.status(503).json({ error: "Database service unavailable" });
        const targetUid = String(req.params.uid || "").trim();
        const adminUser = (req as any).user;
        const { docType, analysisResult } = req.body || {};
        const result = await saveTraderDocumentAiAnalysis({
          db,
          adminUid: adminUser.uid,
          adminEmail: adminUser.email || undefined,
          targetUid,
          docType,
          analysisResult,
        });
        return res.json(result);
      } catch (error: any) {
        console.error("Admin Save Document AI Analysis Error:", error);
        sendHttpError(res, error, req);
      }
    }
  );

  // AT-ADMIN-DISPUTE-01: Authoritative Admin Dispute Resolution with Projection Sync & Participant Notifications
  app.post(
    "/api/admin/disputes/:jobId/resolve",
    requireAdmin,
    requireAdminTier("financial_operator", "resolving disputes"),
    requireAdminScope({ portal: "anytrader", permissions: ["manage_disputes"], actionLabel: "resolving disputes" }),
    async (req, res) => {
      try {
        if (!db) return res.status(503).json({ error: "Database service unavailable" });
        const jobId = String(req.params.jobId || "").trim();
        const adminUser = (req as any).user;
        const { resolution, notes } = req.body || {};
        const result = await executeAdminResolveDisputeCommand({
          db,
          admin: { uid: adminUser.uid, email: adminUser.email || null },
          jobId,
          resolution,
          notes,
          stripe: getOptionalStripeClient(),
        });
        return res.json(result);
      } catch (error: any) {
        console.error("Admin Resolve Dispute Error:", error);
        sendHttpError(res, error, req);
      }
    }
  );

  // AT-ADMIN-VIDEO-KYC-01: Authoritative Admin Video Credential Verification Review
  app.post(
    "/api/admin/traders/:uid/video-verification",
    requireAdmin,
    requireAdminTier("financial_operator", "reviewing trader video credentials"),
    requireAdminScope({ portal: "anytrader", permissions: ["manage_users"], actionLabel: "reviewing trader video credentials" }),
    async (req, res) => {
    try {
      if (!db) return res.status(503).json({ error: "Database service unavailable" });
      const targetUid = String(req.params.uid || "").trim();
      const adminUser = (req as any).user;
      const { decision, reason } = req.body || {};
      const result = await executeAdminVideoVerificationCommand({
        db,
        admin: { uid: adminUser.uid, email: adminUser.email || null },
        targetUid,
        decision,
        reason,
      });
      return res.json(result);
    } catch (error: any) {
      console.error("Admin Video Verification Error:", error);
      sendHttpError(res, error, req);
    }
  });

  // AT-ADMIN-PROVISIONAL-01: Per-Trader Provisional Grace Extension & Duplicate-Phone Override
  app.post(
    "/api/admin/traders/:uid/provisional-override",
    requireAdmin,
    requireAdminTier("super_admin", "overriding provisional trader status"),
    requireAdminScope({ portal: "anytrader", minTier: "super_admin", actionLabel: "overriding provisional trader status" }),
    async (req, res) => {
      try {
        if (!db) return res.status(503).json({ error: "Database service unavailable" });
        const targetUid = String(req.params.uid || "").trim();
        const adminUser = (req as any).user;
        const { action, extendDays, reason } = req.body || {};
        const result = await executeAdminProvisionalOverrideCommand({
          db,
          admin: { uid: adminUser.uid, email: adminUser.email || null },
          targetUid,
          action,
          extendDays,
          reason,
        });
        return res.json(result);
      } catch (error: any) {
        console.error("Admin Provisional Override Error:", error);
        sendHttpError(res, error, req);
      }
    }
  );

  // AT-ADMIN-REVIEW-01: Authoritative Review Moderation & Atomic Rating Recalculation
  app.post("/api/admin/reviews/:reviewId/moderate", requireAdmin, requireAdminTier("financial_operator", "moderating reviews"), requireAdminScope({ portal: "anytrader", permissions: ["manage_jobs", "manage_support"], actionLabel: "moderating reviews" }), async (req, res) => {
    try {
      if (!db) return res.status(503).json({ error: "Database service unavailable" });
      const reviewId = String(req.params.reviewId || "").trim();
      const adminUser = (req as any).user;
      const { action, reason } = req.body || {};
      const result = await executeAdminModerateReviewCommand({
        db,
        admin: { uid: adminUser.uid, email: adminUser.email || null },
        reviewId,
        action,
        reason,
      });
      return res.json(result);
    } catch (error: any) {
      console.error("Admin Review Moderation Error:", error);
      sendHttpError(res, error, req);
    }
  });

  // =========================================================================
  // UNIFIED STRIPE CONNECT ONBOARDING & PAYOUTS (TRADERS, DRIVERS, PROVIDERS)
  // Ensures direct money routing to providers: Platform NEVER holds client funds.
  // =========================================================================

  // 1. Create or Resume Stripe Connect Express Onboarding (AT-PAY-19, AT-PAY-20, AT-STRIPE-CONNECT-01)
  app.post("/api/stripe/create-connect-account", requireAppCheck, requireAuth, paymentLimiter, paymentAttemptAbuseLimiter, async (req, res) => {
    try {
      const authUid = (req as any).user.uid;
      if (!db) throw new BadRequestError("Database not connected");

      const userDoc = await db.collection("users").doc(authUid).get();
      if (!userDoc.exists) throw new NotFoundError("User profile not found");
      const userData = userDoc.data() || {};

      // Enforce payout-eligible provider/driver role before initializing Connect onboarding
      assertPayoutEligibleRole(userData);

      const rawReturnTarget = typeof req.body?.returnTarget === "string" ? req.body.returnTarget.trim().toLowerCase() : "";
      const safeReturnBasePath =
        rawReturnTarget === "profile"
          ? "/profile"
          : rawReturnTarget === "driver-terminal"
            ? "/driver-terminal"
            : rawReturnTarget === "driver-dashboard"
              ? "/driver-dashboard"
              : rawReturnTarget === "driver-return"
                ? "/driver-return"
                : "/billing";
      const safeHashSuffix = rawReturnTarget === "profile" ? "#payments" : "";

      const appUrl = getAuthoritativeAppUrl();
      let stripe;
      try {
        stripe = getStripe();
      } catch (e) {
        if (process.env.NODE_ENV === 'production' || process.env.ALLOW_MOCK_PAYMENTS !== 'true') {
          console.error("Stripe is not configured in production/live environment. Refusing mock Connect onboarding bypass.");
          return res.status(503).json({ error: "Stripe Connect onboarding is currently unavailable: Stripe gateway is unconfigured." });
        }
        // Fallback for dev / mock testing ONLY when ALLOW_MOCK_PAYMENTS === "true"
        const mockAccountId = userData.stripeAccountId || `acct_mock_${authUid.substring(0, 12)}`;
        await db.collection("users").doc(authUid).set({
          stripeAccountId: mockAccountId,
          stripeOnboardingComplete: true,
          payoutsEnabled: true,
          chargesEnabled: true,
          updatedAt: admin.firestore.FieldValue.serverTimestamp()
        }, { merge: true });

        return res.json({
          success: true,
          mock: true,
          stripeAccountId: mockAccountId,
          url: `${appUrl}${safeReturnBasePath}?stripe_connect=success&account_id=${mockAccountId}${safeHashSuffix}`
        });
      }

      const { accountId } = await ensureStripeAccountForProvider({
        db,
        stripe,
        authUid,
        userData,
        requestedBusinessType: req.body?.businessType,
      });

      const accountLink = await stripe.accountLinks.create({
        account: accountId,
        refresh_url: `${appUrl}${safeReturnBasePath}?stripe_connect=refresh${safeHashSuffix}`,
        return_url: `${appUrl}${safeReturnBasePath}?stripe_connect=success&account_id=${accountId}${safeHashSuffix}`,
        type: "account_onboarding",
      });

      res.json({
        success: true,
        url: accountLink.url,
        stripeAccountId: accountId
      });
    } catch (error: any) {
      console.error("Create Connect Account Error:", error);
      sendHttpError(res, error, req);
    }
  });

  // 2. Query Stripe Connect Status & Sync with Firestore
  app.get("/api/stripe/account-status", requireAuth, async (req, res) => {
    try {
      const authUid = (req as any).user.uid;
      if (!db) return res.json({ connected: false, payoutsEnabled: false, chargesEnabled: false, detailsSubmitted: false });

      const userDoc = await db.collection("users").doc(authUid).get();
      if (!userDoc.exists) return res.json({ connected: false, payoutsEnabled: false, chargesEnabled: false, detailsSubmitted: false });
      const userData = userDoc.data() || {};
      const accountId = userData.stripeAccountId;

      if (!accountId) {
        return res.json({ connected: false, payoutsEnabled: false, chargesEnabled: false, detailsSubmitted: false });
      }

      const isMockDisallowed = process.env.NODE_ENV === 'production' || process.env.ALLOW_MOCK_PAYMENTS !== 'true';

      if (accountId.startsWith("acct_mock_")) {
        if (isMockDisallowed) {
          return res.json({
            connected: false,
            stripeAccountId: accountId,
            payoutsEnabled: false,
            chargesEnabled: false,
            detailsSubmitted: false,
            error: "Mock Stripe account is invalid in live environments."
          });
        }
        return res.json({
          connected: true,
          mock: true,
          stripeAccountId: accountId,
          payoutsEnabled: true,
          chargesEnabled: true,
          detailsSubmitted: true
        });
      }

      let stripe;
      try {
        stripe = getStripe();
      } catch (e) {
        if (isMockDisallowed) {
          return res.status(503).json({
            connected: false,
            payoutsEnabled: false,
            chargesEnabled: false,
            detailsSubmitted: false,
            error: "Stripe service is unavailable: Gateway is unconfigured."
          });
        }
        return res.json({
          connected: true,
          mock: true,
          stripeAccountId: accountId,
          payoutsEnabled: true,
          chargesEnabled: true,
          detailsSubmitted: true
        });
      }

      const account = await stripe.accounts.retrieve(accountId);
      const payoutsEnabled = Boolean(account.payouts_enabled);
      const chargesEnabled = Boolean(account.charges_enabled);
      const detailsSubmitted = Boolean(account.details_submitted);

      if (
        payoutsEnabled !== Boolean(userData.payoutsEnabled) ||
        chargesEnabled !== Boolean(userData.chargesEnabled) ||
        detailsSubmitted !== Boolean(userData.stripeOnboardingComplete)
      ) {
        await db.collection("users").doc(authUid).set({
          payoutsEnabled,
          chargesEnabled,
          stripeOnboardingComplete: detailsSubmitted,
          updatedAt: admin.firestore.FieldValue.serverTimestamp()
        }, { merge: true });
      }

      res.json({
        connected: true,
        stripeAccountId: accountId,
        payoutsEnabled,
        chargesEnabled,
        detailsSubmitted
      });
    } catch (error: any) {
      console.error("Stripe Account Status Error:", error);
      sendHttpError(res, error, req);
    }
  });

  // 3. Create Login Link to Stripe Express Dashboard (AT-PAY-22, AT-PAY-23)
  app.post("/api/stripe/create-login-link", requireAppCheck, requireAuth, paymentLimiter, paymentAttemptAbuseLimiter, async (req, res) => {
    try {
      const authUid = (req as any).user.uid;
      if (!db) throw new BadRequestError("Database not connected");

      const userDoc = await db.collection("users").doc(authUid).get();
      const userData = userDoc.data() || {};
      const accountId = userData.stripeAccountId;

      if (!accountId) {
        throw new BadRequestError("No connected Stripe account found for this user");
      }

      const isMockDisallowed = process.env.NODE_ENV === 'production' || process.env.ALLOW_MOCK_PAYMENTS !== 'true';

      if (accountId.startsWith("acct_mock_")) {
        if (isMockDisallowed) {
          return res.status(400).json({ error: "Mock Stripe accounts do not have an Express Dashboard in live environments." });
        }
        const appUrl = getAuthoritativeAppUrl();
        return res.json({ url: `${appUrl}/billing?dashboard=mock_express` });
      }

      let stripe;
      try {
        stripe = getStripe();
      } catch (e) {
        if (isMockDisallowed) {
          return res.status(503).json({ error: "Stripe service is unavailable: Gateway is unconfigured." });
        }
        const appUrl = getAuthoritativeAppUrl();
        return res.json({ url: `${appUrl}/billing?dashboard=mock_express` });
      }

      const loginLink = await stripe.accounts.createLoginLink(accountId);
      res.json({ url: loginLink.url });
    } catch (error: any) {
      console.error("Create Login Link Error:", error);
      sendHttpError(res, error, req);
    }
  });

  // 4. Unified Provider Balance (Traders & Drivers)
  app.get("/api/stripe/balance", requireAuth, async (req, res) => {
    try {
      const authUid = (req as any).user.uid;
      if (!db) return res.status(503).json({ error: "Database backend unavailable" });

      const userDoc = await db.collection("users").doc(authUid).get();
      if (!userDoc.exists) return res.status(404).json({ error: "User not found" });

      const stripeAccountId = userDoc.data()?.stripeAccountId;
      if (!stripeAccountId) return res.status(400).json({ error: "No Stripe account connected" });

      const isMockDisallowed = process.env.NODE_ENV === 'production' || process.env.ALLOW_MOCK_PAYMENTS !== 'true';

      if (stripeAccountId.startsWith("acct_mock_")) {
        if (isMockDisallowed) {
          return res.status(400).json({ error: "Mock Stripe accounts are not supported in live environments." });
        }
        return res.json({ available: 150.00, pending: 45.00, currency: 'gbp', mock: true });
      }

      let stripe;
      try {
        stripe = getStripe();
      } catch (e) {
        if (isMockDisallowed) {
          return res.status(503).json({ error: "Stripe service is unavailable: Gateway is unconfigured." });
        }
        return res.json({ available: 0, pending: 0, currency: 'gbp', mock: true });
      }

      const balance = await stripe.balance.retrieve({
        stripeAccount: stripeAccountId,
      });

      const available = balance.available.find(b => b.currency === 'gbp')?.amount || 0;
      const pending = balance.pending.find(b => b.currency === 'gbp')?.amount || 0;

      res.json({
        available: available / 100,
        pending: pending / 100,
        currency: 'gbp'
      });
    } catch (error: any) {
      console.error("Stripe Balance Error:", error);
      sendHttpError(res, error, req);
    }
  });

  // 5. Unified Provider Payout Request (Traders & Drivers — AT-PAY-09 Idempotent + Locked)
  app.post("/api/stripe/request-payout", requireAppCheck, requireAuth, paymentLimiter, paymentAttemptAbuseLimiter, async (req, res) => {
    try {
      const authUid = (req as any).user.uid;
      const { amount, idempotencyKey: bodyIdempotencyKey } = req.body || {};
      const headerIdempotencyKey =
        req.header("Idempotency-Key") ||
        req.header("x-idempotency-key") ||
        (typeof bodyIdempotencyKey === "string" ? bodyIdempotencyKey : "");

      const isMockDisallowed =
        process.env.NODE_ENV === "production" || process.env.ALLOW_MOCK_PAYMENTS !== "true";
      const stripe = getOptionalStripeClient();

      const result = await executeProviderPayoutCommand({
        db,
        stripe,
        authUid,
        idempotencyKey: headerIdempotencyKey,
        amountGbp: amount,
        isMockDisallowed,
      });

      return res.json(result);
    } catch (error: any) {
      console.error("Provider Payout Error:", error);
      if (error?.status === 503) {
        return res.status(503).json({ error: error.message });
      }
      sendHttpError(res, error, req);
    }
  });

  // Manual Driver Payouts Trigger (Admin: financial_operator+ with audit context & optional dual-control gate)
  app.post(
    "/api/admin/trigger-payouts",
    requireAdmin,
    requireAdminTier("financial_operator", "triggering driver payouts"),
    requireAdminScope({ portal: "anyroller", permissions: ["manage_payouts"], actionLabel: "triggering driver payouts" }),
    async (req, res) => {
    try {
      const actor: AdminActor = (req as any).adminActor;
      const reason = typeof req.body?.reason === "string" ? req.body.reason.trim() : "Manual admin driver payout batch";
      const approvalRequestId = typeof req.body?.approvalRequestId === "string" ? req.body.approvalRequestId.trim() : "";
      const estimatedAmountGbp = Number(req.body?.estimatedAmountGbp) || 0;
      const requireDualControl =
        req.body?.requireDualControl === true || estimatedAmountGbp >= DUAL_CONTROL_THRESHOLD_GBP;

      if (requireDualControl) {
        await consumeDualControlApproval(db, approvalRequestId, "manual_driver_payout_batch", actor);
      }

      const result = await runDriverPayoutOrchestration({
        uid: actor.uid,
        email: actor.email,
        triggerSource: approvalRequestId ? "approval_execution" : "manual_admin",
        reason,
        approvalRequestId: approvalRequestId || undefined,
      });
      if (!result?.success) {
        return res.status(500).json(result);
      }
      res.json(result);
    } catch (err: any) {
      console.error("Manual payout orchestration failed:", err);
      sendHttpError(res, err, req);
    }
  });

  // Manual Trigger for Consultancy Scheduled Jobs (AT-CONS-SCHED-01: real workers & visible error propagation)
  app.post("/api/admin/trigger-consultancy-jobs", requireAdmin, requireAdminTier("financial_operator", "triggering consultancy jobs"), async (req, res) => {
    try {
      const recurringSessions = await runConsultancyRecurringSessionCreator();
      const matchScores = await runConsultancyScoreRecalculator();

      const allErrors = [...(recurringSessions.errors || []), ...(matchScores.errors || [])];
      const bothFailed = recurringSessions.status === "failed" && matchScores.status === "failed";
      const anyFailedOrPartial =
        recurringSessions.status === "failed" ||
        matchScores.status === "failed" ||
        recurringSessions.status === "partial" ||
        matchScores.status === "partial";
      const bothSkipped = recurringSessions.status === "skipped" && matchScores.status === "skipped";

      const httpStatus = bothFailed ? 500 : anyFailedOrPartial ? 207 : 200;
      res.status(httpStatus).json({
        success: !bothFailed && !anyFailedOrPartial && !bothSkipped,
        status: bothFailed ? "failed" : anyFailedOrPartial ? "partial" : bothSkipped ? "skipped" : "executed",
        recurringSessions,
        matchScores,
        errors: allErrors,
        timestamp: new Date().toISOString(),
      });
    } catch (err: any) {
      console.error("Consultancy background jobs failed:", err);
      sendHttpError(res, err, req);
    }
  });

  // Platform Fee Settlement Route (AT-RIDE-PAY-07: strict DB-authoritative balance & webhook ledger settlement)
  app.post("/api/driver/settle-fees", requireAppCheck, requireAuth, paymentLimiter, paymentAttemptAbuseLimiter, async (req, res) => {
    try {
      if (!db) {
        return res.status(503).json({ error: "Database backend unavailable for fee settlement." });
      }
      const driverId = (req as any).user.uid;
      const appUrl = getAuthoritativeAppUrl();

      let stripe;
      try {
        stripe = getStripe();
      } catch {
        return res.status(503).json({
          error: "Fee settlement is currently unavailable: Stripe gateway is unconfigured.",
        });
      }

      const result = await createDriverFeeSettlementCheckout({
        db,
        driverId,
        stripeClient: stripe,
        appUrl,
      });

      res.json({ url: result.url, sessionId: result.sessionId, intentId: result.intentId });
    } catch (error: any) {
      console.error("Fee Settlement Error:", error);
      sendHttpError(res, error, req);
    }
  });

  // Authoritative Stripe Webhook Fee Settlement Status Lookup (replaces redirect-URL settlement)
  // Supports both session-specific lookup (`?session_id=cs_...`) and driver financial summary
  // polling without `session_id` (used by Android Driver App `refreshFinancials()`).
  app.get("/api/driver/fee-settlement-status", requireAuth, async (req, res) => {
    try {
      if (!db) {
        return res.status(503).json({ error: "Database backend unavailable" });
      }
      const caller = (req as any).user;
      const sessionId = String(req.query?.session_id || "").trim();
      const ridesConfig = await loadRidesFareConfig(db);
      const maxPendingPlatformFeesGbp = ridesConfig.maxPendingPlatformFeesGbp || 50;

      if (!sessionId) {
        const driverSnap = await db.collection("users").doc(caller.uid).get();
        const driverData = driverSnap.exists ? driverSnap.data() || {} : {};
        const pendingPlatformFees = Math.max(0, Number(driverData.pendingPlatformFees || 0));
        return res.json({
          settled: pendingPlatformFees <= 0,
          status: pendingPlatformFees <= 0 ? "clear" : "outstanding",
          pendingPlatformFees,
          maxPendingPlatformFeesGbp,
          dispatchPaused: pendingPlatformFees >= maxPendingPlatformFeesGbp,
          lastFeeSettlementAmount: Number(driverData.lastFeeSettlementAmount || 0),
          lastAutoFeeRecoveryAmount: Number(driverData.lastAutoFeeRecoveryAmount || 0),
        });
      }

      const settlementSnap = await db.collection("driver_fee_settlements").doc(sessionId).get();
      if (settlementSnap.exists) {
        const data = settlementSnap.data() || {};
        if (data.driverId !== caller.uid && caller.isAdmin !== true && caller.admin !== true) {
          return res.status(403).json({ error: "Forbidden: Settlement does not belong to this driver." });
        }
        return res.json({
          settled: true,
          status: "settled",
          settledAmount: Number(data.settledAmount || 0),
          sessionId,
        });
      }

      const driverSnap = await db.collection("users").doc(caller.uid).get();
      const pendingPlatformFees = driverSnap.exists ? Number(driverSnap.data()?.pendingPlatformFees || 0) : null;
      return res.json({
        settled: false,
        status: "pending",
        pendingPlatformFees,
        maxPendingPlatformFeesGbp,
        sessionId,
      });
    } catch (error: any) {
      console.error("Fee Settlement Status Error:", error);
      sendHttpError(res, error, req);
    }
  });

  // Legacy URL-redirect settlement endpoint locked down — fees settle strictly via signed Stripe webhooks
  app.post("/api/driver/confirm-fee-settlement", requireAuth, async (_req, res) => {
    return res.status(403).json({
      error: "Direct settlement confirmation is disabled; platform fee settlements are reconciled strictly via signed Stripe webhooks.",
    });
  });

  // Server-Authoritative Milestone Release Route & QR Handshake (V6 Hardened + AF-202/AF-203)
  app.post("/api/release-milestone", requireAuth, paymentLimiter, paymentAttemptAbuseLimiter, handshakeLimiter, async (req, res) => {
    try {
      const { jobId, quoteId, milestoneId, isQrHandshake, approvalRequestId } = req.body;
      const handshakeCode = req.body.handshakeCode || req.body.pin || req.body.verificationPin;
      const authUser = (req as any).user;
      const authUid = authUser.uid;
      if (!db) throw new BadRequestError("Database not initialized");
      const firestoreDb = db;
      if (!jobId || !quoteId) throw new BadRequestError("jobId and quoteId are required");

      const idempotencyKey = (req.headers["x-idempotency-key"] as string) || 
        (req.headers["idempotency-key"] as string) || 
        req.body.idempotencyKey || 
        "";

      if (!idempotencyKey || typeof idempotencyKey !== "string" || idempotencyKey.trim().length < 8) {
        throw new BadRequestError("A stable, non-empty Idempotency-Key is required for payment operations (minimum 8 characters)");
      }

      // Check Stripe integration readiness
      let stripeClient = null;
      try {
        stripeClient = getStripe();
      } catch (e) {}

      if (process.env.NODE_ENV === "production" && !stripeClient) {
        throw new InternalServerError("Stripe integration unavailable for escrow transfer");
      }

      // Persist QR PIN failures per job/user across server instances and restarts.
      if (isQrHandshake) {
        await PaymentLedgerEngine.validateAndRecordQrHandshakeAttempt(firestoreDb, {
          jobId, authUid,
          handshakeCode: typeof handshakeCode === "string" ? handshakeCode : undefined,
        });
      }

      // AF-202: When an administrator invokes escrow release as an admin override (not as the job owner or QR trader),
      // enforce financial_operator tier, AnyTrader manage_payouts scope, and £500 dual-control approval.
      const callerHasAdminClaim = await checkIsAdmin(authUser);
      let authorizedAdminOverride = false;
      if (callerHasAdminClaim) {
        const [jobPreSnap, quotePreSnap] = await Promise.all([
          firestoreDb.collection("jobs").doc(jobId).get(),
          firestoreDb.collection("jobs").doc(jobId).collection("quotes").doc(quoteId).get(),
        ]);
        const jobPreData = jobPreSnap.exists ? (jobPreSnap.data() || {}) : {};
        const quotePreData = quotePreSnap.exists ? (quotePreSnap.data() || {}) : {};
        const isJobOwnerCaller =
          jobPreData.homeownerId === authUid ||
          jobPreData.userId === authUid ||
          jobPreData.customerId === authUid;
        const isAcceptedTraderQrCaller =
          Boolean(isQrHandshake) &&
          (quotePreData.tradespersonId === authUid || quotePreData.traderId === authUid);

        if (!isJobOwnerCaller && !isAcceptedTraderQrCaller) {
          const adminActor = await hydrateAdminActorOnRequest(req, authUser);
          const targetAmountGbp = resolveMilestoneTargetAmountGbp(quotePreData, milestoneId);
          await assertAdminEscrowReleaseAuthorized({
            db: firestoreDb,
            adminActor,
            isSuspended: Boolean((req as any).adminActorSuspended),
            jobId,
            quoteId,
            milestoneId,
            targetAmountGbp,
            approvalRequestId: typeof approvalRequestId === "string" ? approvalRequestId : undefined,
          });
          authorizedAdminOverride = true;
        }
      }

      // Delegate to canonical authority
      const result = await PaymentLedgerEngine.releaseEscrowFunds(firestoreDb, {
        jobId,
        quoteId,
        milestoneId,
        authUid,
        idempotencyKey,
        isQrHandshake: Boolean(isQrHandshake),
        handshakeCode: typeof handshakeCode === "string" ? handshakeCode : undefined,
        isAdmin: authorizedAdminOverride
      });

      // Execute Stripe side-effects
      const stripeTransferResult = await PaymentLedgerEngine.executeStripeEscrowTransfer(
        firestoreDb,
        {
          jobId,
          quoteId,
          milestoneId: result.milestoneId || milestoneId,
          idempotencyKey,
          traderId: result.traderId,
          netPayoutPence: result.netPayoutPence,
          ledgerEntryId: result.ledgerEntryId,
          targetMilestoneTitle: result.targetMilestoneTitle,
          jobNo: result.jobNo,
          stripePaymentIntentId: result.stripePaymentIntentId,
          isDestinationCharge: result.isDestinationCharge,
        },
        { stripe: stripeClient }
      );

      // A Stripe API error can be ambiguous: the transfer may have been created even if
      // the response was lost. Keep the milestone's original operation key and released
      // state locked for reconciliation; a new caller key must not create a second transfer.
      if (stripeTransferResult.transferStatus === "reconciliation_required") {
        await firestoreDb.runTransaction(async (tx: any) => {
          const qRef = firestoreDb.collection("jobs").doc(jobId).collection("quotes").doc(quoteId);
          const qSnap = await tx.get(qRef);
          if (!qSnap.exists) return;
          const qData = qSnap.data();
          const milestones = (qData?.milestones || []).map((m: any) => {
            if (m.id !== (result.milestoneId || milestoneId) || m.releaseOperationId !== idempotencyKey) return m;
            return {
              ...m,
              status: "funds_released",
              releaseStatus: "reconciliation_required",
              lastTransferError: stripeTransferResult.error,
            };
          });
          tx.update(qRef, { milestones });
        });

        return res.status(502).json({
          success: false,
          error: "Stripe transfer outcome is ambiguous. The milestone remains locked to its original operation key pending reconciliation; do not retry with a new idempotency key.",
          stripeTransferStatus: "reconciliation_required",
          stripeError: stripeTransferResult.error,
        });
      }

      // A preflight failure is known to have occurred before the Stripe transfer call.
      // Only this definite-no-transfer case may safely restore the milestone to funded.
      if (stripeTransferResult.transferStatus === "failed") {
        await firestoreDb.runTransaction(async (tx: any) => {
          const qRef = firestoreDb.collection("jobs").doc(jobId).collection("quotes").doc(quoteId);
          const qSnap = await tx.get(qRef);
          if (qSnap.exists) {
            const qData = qSnap.data();
            let matchedCurrentOperation = false;
            const milestones = (qData?.milestones || []).map((m: any) => {
              if (m.id !== (result.milestoneId || milestoneId) || m.releaseOperationId !== idempotencyKey) {
                return m;
              }
              matchedCurrentOperation = true;
              return {
                ...m,
                status: "funded",
                releaseStatus: "failed",
                lastTransferError: stripeTransferResult.error,
                releaseOperationId: null,
              };
            });
            if (matchedCurrentOperation) {
              tx.update(qRef, { milestones });
              // The job-level payment fields aggregate multiple milestones/quotes.
              // Leave that projection to the canonical reconciler rather than marking
              // the entire job funded because one milestone release failed.
            }
          }
        });

        // Also update ledger
        const ledgerSnap = await firestoreDb
          .collection("payment_ledger")
          .where("idempotencyKey", "==", idempotencyKey)
          .get();
        if (!ledgerSnap.empty) {
          await ledgerSnap.docs[0].ref.update({
            status: "failed",
            transferStatus: "failed",
            transferError: stripeTransferResult.error,
          });
        }

        // Release stale completed idempotency lock on definite preflight failure so clean retry works
        await PaymentLedgerEngine.releaseFailedPreflightIdempotencyLock(firestoreDb, idempotencyKey).catch(() => {});

        return res.status(502).json({
          success: false,
          error: `Stripe escrow transfer failed: ${stripeTransferResult.error}. Milestone remains funded and can be retried.`,
          stripeTransferStatus: "failed",
          stripeError: stripeTransferResult.error,
        });
      }

      // Reconcile parent job aggregate paymentStatus & isPaid (+ official invoice) after transfer confirmation
      const jobPaymentProjection = await PaymentLedgerEngine.reconcileJobPaymentStatus(firestoreDb, {
        jobId,
        quoteId,
        isQrHandshake: Boolean(isQrHandshake),
      }).catch(() => ({
        allMilestonesReleased: false,
        anyMilestoneReleased: true,
        paymentStatus: null,
        isPaid: false,
      }));

      // Notify Trader (outside transaction) with status-aware notification messaging
      if (result.traderId) {
        const notif = PaymentLedgerEngine.formatReleaseNotification({
          transferStatus: stripeTransferResult.transferStatus,
          isQrHandshake: Boolean(isQrHandshake),
          jobNo: result.jobNo,
          targetMilestoneTitle: result.targetMilestoneTitle,
        });

        await firestoreDb.collection("notifications").add({
          userId: result.traderId,
          title: notif.title,
          message: notif.message,
          type: "status",
          link: `/job/${jobId}`,
          read: false,
          createdAt: admin.firestore.FieldValue.serverTimestamp()
        }).catch(() => {});
      }

      res.json({
        ...result,
        stripeTransferStatus: stripeTransferResult.transferStatus,
        stripeTransferId: stripeTransferResult.stripeTransferId,
        stripeError: stripeTransferResult.error,
        jobPaymentStatus: jobPaymentProjection.paymentStatus,
        jobIsPaid: jobPaymentProjection.isPaid,
      });
    } catch (error: any) {
      console.error("Milestone Release Error:", error);
      sendHttpError(res, error, req);
    }
  });

  // Milestone Work Submission & Homeowner Review / Approval Workflow (AT-CJ-MILESTONE-01)
  app.post("/api/milestones/submit-work", requireAuth, generalLimiter, async (req, res) => {
    try {
      const authUser = (req as any).user;
      if (!db) return res.status(503).json({ error: "Database service unavailable" });
      const { jobId, quoteId, milestoneId, deliverableNotes, deliverablePhotos } = req.body || {};
      const result = await PaymentLedgerEngine.submitMilestoneWork(db, {
        jobId,
        quoteId,
        milestoneId,
        authUid: authUser.uid,
        deliverableNotes,
        deliverablePhotos,
      });
      return res.json(result);
    } catch (error: any) {
      sendHttpError(res, error, req);
    }
  });

  app.post("/api/milestones/review-work", requireAuth, generalLimiter, async (req, res) => {
    try {
      const authUser = (req as any).user;
      if (!db) return res.status(503).json({ error: "Database service unavailable" });
      const { jobId, quoteId, milestoneId, decision, revisionReason } = req.body || {};
      const isAdmin = await checkIsAdmin(authUser);
      const result = await PaymentLedgerEngine.reviewMilestoneWork(db, {
        jobId,
        quoteId,
        milestoneId,
        authUid: authUser.uid,
        decision,
        revisionReason,
        isAdmin,
      });
      return res.json(result);
    } catch (error: any) {
      sendHttpError(res, error, req);
    }
  });

  // Server-Authoritative Review Submission & Rating Aggregation (PL-01 & Task 4.4 Hardened)
  app.post("/api/reviews/submit", requireAuth, reviewLimiter, async (req, res) => {
    try {
      const reviewerId = (req as any).user.uid;
      const {
        jobId,
        revieweeId,
        rating,
        comment = "",
        recommended = true,
      } = req.body;
      const type: ReviewType =
        req.body?.type === "homeowner_review" ? "homeowner_review" : "tradesperson_review";

      if (!db) {
        return res.status(503).json({
          error: "Database not initialized on server",
          fallbackToClient: true
        });
      }
      const firestoreDb = db;
      if (!jobId || !revieweeId) throw new BadRequestError("Job ID and Reviewee ID are required");

      if (reviewerId === revieweeId) {
        throw new BadRequestError("Self-reviews are strictly forbidden.");
      }

      const numRating = Number(rating);
      if (!Number.isInteger(numRating) || numRating < 1 || numRating > 5) {
        throw new BadRequestError("Rating must be a whole number from 1 to 5.");
      }

      let globalFairnessConfig: Record<string, any> | null = null;
      let priorReviewerRatings: number[] = [];
      try {
        const [cfgSnap, priorReviewsSnap] = await Promise.all([
          firestoreDb.collection("platform_config").doc("global").get(),
          type === "tradesperson_review"
            ? firestoreDb.collection("reviews").where("reviewerId", "==", reviewerId).limit(25).get()
            : Promise.resolve(null),
        ]);
        if (cfgSnap?.exists) {
          globalFairnessConfig = cfgSnap.data() || null;
        }
        if (priorReviewsSnap && Array.isArray(priorReviewsSnap.docs)) {
          priorReviewerRatings = priorReviewsSnap.docs
            .map((d: any) => Number(d.data()?.rating))
            .filter((r: number) => Number.isFinite(r) && r >= 1 && r <= 5);
        }
      } catch {
        // Fail open to standard review handling if config or history query is unavailable
      }

      const complainerAssessment =
        type === "tradesperson_review"
          ? evaluateSerialComplainerAdjustment(priorReviewerRatings, numRating, globalFairnessConfig)
          : {
              protectionEnabled: false,
              threshold: 2.5,
              priorReviewCount: 0,
              priorAverageRating: null,
              isSerialComplainer: false,
              effectiveWeight: 1,
              forceCoolingOff: false,
            };

      const isLowRating =
        (numRating <= 2 || complainerAssessment.forceCoolingOff) && type === "tradesperson_review";
      const status = isLowRating ? "cooling_off" : "published";
      const publishAt = isLowRating
        ? new Date(Date.now() + 14 * 24 * 60 * 60 * 1000) // 14-day cooling-off
        : new Date();

      // Deterministic document ID ensures one review per job per direction enforced atomically
      const reviewDocId = `${jobId}_${type}`;
      const reviewRef = firestoreDb.collection("reviews").doc(reviewDocId);
      const jobRef = firestoreDb.collection("jobs").doc(jobId);
      const userRef = firestoreDb.collection("users").doc(revieweeId);
      const publicProfileRef = firestoreDb.collection("public_profiles").doc(revieweeId);

      await firestoreDb.runTransaction(async (transaction) => {
        const [jobDoc, existingReviewDoc, userDoc, publicProfileDoc] = await Promise.all([
          transaction.get(jobRef),
          transaction.get(reviewRef),
          transaction.get(userRef),
          transaction.get(publicProfileRef),
        ]);

        if (!jobDoc.exists) throw new NotFoundError(`Job ${jobId} not found`);
        const jobData = jobDoc.data() || {};

        // Authoritative validation: counterparty engagement, ownership, and job status == 'completed'
        assertCanReview(jobData, reviewerId, revieweeId, type);

        if (existingReviewDoc.exists) {
          throw new ConflictError("This job has already been reviewed.");
        }

        // 1. Write the review document
        transaction.set(reviewRef, {
          id: reviewRef.id,
          jobId,
          reviewerId,
          revieweeId,
          type,
          rating: numRating,
          reviewWeight: complainerAssessment.effectiveWeight,
          serialComplainerProtectionApplied: complainerAssessment.isSerialComplainer,
          comment: String(comment).slice(0, 2000),
          recommended: type === "tradesperson_review" ? Boolean(recommended) : false,
          status,
          publishAt: admin.firestore.Timestamp.fromDate(publishAt),
          createdAt: admin.firestore.FieldValue.serverTimestamp()
        });

        // 2. Update user profile & public_profiles aggregates atomically (only if not in cooling off period)
        if (!isLowRating && userDoc.exists) {
          const userData = userDoc.data();
          const nowIso = new Date().toISOString();
          if (type === "tradesperson_review") {
            const currentRating = Number(userData?.rating) || 0;
            const currentTotalReviews = Number(userData?.totalReviews) || 0;
            const currentTotalRecommendations = Number(userData?.totalRecommendations) || 0;
            const weight = complainerAssessment.effectiveWeight;

            const newTotalReviews = currentTotalReviews + 1;
            const weightedDenominator = currentTotalReviews + weight;
            const newRating = Number(
              (((currentRating * currentTotalReviews) + numRating * weight) / weightedDenominator).toFixed(2)
            );
            const newTotalRecommendations = recommended ? currentTotalRecommendations + 1 : currentTotalRecommendations;

            const ratingPatch = {
              rating: newRating,
              totalReviews: newTotalReviews,
              totalRecommendations: newTotalRecommendations,
              updatedAt: nowIso,
            };
            transaction.update(userRef, ratingPatch);
            if (publicProfileDoc.exists) {
              transaction.update(publicProfileRef, ratingPatch);
            }
          } else {
            const currentRating = Number(userData?.homeownerRating) || 0;
            const currentTotalReviews = Number(userData?.totalHomeownerReviews) || 0;

            const newTotalReviews = currentTotalReviews + 1;
            const newRating = Number((((currentRating * currentTotalReviews) + numRating) / newTotalReviews).toFixed(2));

            const homeownerPatch = {
              homeownerRating: newRating,
              totalHomeownerReviews: newTotalReviews,
              updatedAt: nowIso,
            };
            transaction.update(userRef, homeownerPatch);
            if (publicProfileDoc.exists) {
              transaction.update(publicProfileRef, homeownerPatch);
            }
          }
        }

        // 3. Mark job review indicator (Do not alter status; completion is managed strictly by /api/jobs/:id/complete)
        if (type === "tradesperson_review") {
          transaction.update(jobRef, {
            hasReview: true,
            hasHomeownerReview: true,
            updatedAt: admin.firestore.FieldValue.serverTimestamp()
          });
        } else {
          transaction.update(jobRef, {
            hasTradespersonReview: true,
            updatedAt: admin.firestore.FieldValue.serverTimestamp()
          });
        }

        // 4. Write reviewee notification atomically inside the same transaction (AT-CJ-REVIEW-04)
        const reviewNotifRef = firestoreDb.collection("notifications").doc(`review_${reviewDocId}_${revieweeId}`);
        if (isLowRating) {
          const delayDays = 3 + Math.floor(Math.random() * 5);
          const visibleAt = new Date(Date.now() + delayDays * 24 * 60 * 60 * 1000);
          transaction.set(reviewNotifRef, {
            userId: revieweeId,
            title: "Trust & Fairness Update",
            message: "The Trust & Fairness engine is conducting a standard quality review of a recent interaction. This process ensures platform balance and takes 14 days.",
            type: "system",
            read: false,
            visibleAt: admin.firestore.Timestamp.fromDate(visibleAt),
            createdAt: admin.firestore.FieldValue.serverTimestamp(),
            link: `/job/${jobId}`
          });
        } else {
          transaction.set(reviewNotifRef, {
            userId: revieweeId,
            title: "New Review Received! ⭐",
            message: `You received a ${numRating}-star review for your recent job.`,
            type: "system",
            read: false,
            createdAt: admin.firestore.FieldValue.serverTimestamp(),
            link: `/job/${jobId}`
          });
        }
      });

      // Non-fatal post-commit domain event dispatch so committed reviews never trigger API failure
      try {
        await domainEvents.dispatch("REVIEW_SUBMITTED", reviewRef.id, reviewerId, {
          jobId,
          revieweeId,
          rating: numRating,
          isLowRating
        }, reviewRef.id, firestoreDb);
      } catch (eventErr) {
        console.warn("[/api/reviews/submit] Non-fatal post-commit domain event notice:", eventErr);
      }

      res.json({
        success: true,
        reviewId: reviewRef.id,
        isLowRating,
        status
      });
    } catch (error: any) {
      if (
        error?.code === 7 ||
        String(error?.message || error).includes("PERMISSION_DENIED") ||
        String(error?.message || error).includes("Missing or insufficient permissions")
      ) {
        console.warn("[/api/reviews/submit] Server-side Admin SDK lacks database permission in sandbox. Signaling client-side fallback.");
        return res.status(503).json({
          error: "Server database permissions unavailable in this environment",
          fallbackToClient: true
        });
      }
      console.error("Review Submission Error:", error);
      sendHttpError(res, error, req);
    }
  });

  // Server-Authoritative Account Profile Initialization (PL-02 Hardened)
  app.post("/api/account/bootstrap-profile", requireAuth, paymentLimiter, async (req, res) => {
    try {
      const caller = (req as any).user;
      const clientIp = req.ip || req.socket.remoteAddress;
      const allowFallback = isClientProfileFallbackAllowed(process.env.NODE_ENV);

      if (!db) {
        if (!allowFallback) {
          return res.status(503).json({
            error: "Account registration service is temporarily unavailable. Please try again shortly.",
          });
        }
        const parseResult = bootstrapProfileSchema.safeParse(req.body);
        if (!parseResult.success) {
          throw new BadRequestError(`Invalid profile payload: ${parseResult.error.message}`);
        }
        return res.status(200).json({
          success: true,
          uid: caller.uid,
          fallbackToClient: true,
          message: "Server database connection uninitialized. Client authorized to persist profile."
        });
      }

      const result = await executeBootstrapProfileCommand(db, caller, req.body, clientIp, {
        requirePhone: true,
        requireComplianceAcceptance: true,
      });
      res.status(201).json(result);
    } catch (error: any) {
      if (
        error?.code === 7 ||
        error?.message?.includes("PERMISSION_DENIED") ||
        error?.message?.includes("Missing or insufficient permissions")
      ) {
        if (!isClientProfileFallbackAllowed(process.env.NODE_ENV)) {
          console.error("[/api/account/bootstrap-profile] Production Firestore Admin SDK access restricted. Refusing client fallback:", error.message);
          return res.status(503).json({
            error: "Account registration service is temporarily unavailable. Please try again shortly.",
          });
        }
        console.warn("[/api/account/bootstrap-profile] Server Firestore access restricted (non-production). Authorizing client SDK persistence:", error.message);
        return res.status(200).json({
          success: true,
          uid: (req as any).user?.uid,
          fallbackToClient: true,
          message: "Server database connection restricted. Client authorized to persist profile."
        });
      }
      sendHttpError(res, error, req);
    }
  });

  // Server-Authoritative Homeowner -> Dual-Role Tradesperson Self-Service Upgrade (Task 8)
  app.post("/api/account/upgrade-to-trader", requireAuth, paymentLimiter, async (req, res) => {
    try {
      const caller = (req as any).user;
      if (!db) {
        return res.status(503).json({ error: "Database service unavailable. Please try again shortly." });
      }
      const result = await executeUpgradeHomeownerToTraderCommand(db, caller, req.body);
      res.status(200).json(result);
    } catch (error: any) {
      sendHttpError(res, error, req);
    }
  });

  // Server-Authoritative UK GDPR Data Portability Export (Task 11)
  app.post("/api/account/gdpr/export", requireAuth, paymentLimiter, async (req, res) => {
    try {
      const caller = (req as any).user;
      if (!db) {
        return res.status(503).json({ error: "Database service unavailable. Please try again shortly." });
      }
      const exportPayload = await executeExportUserDataCommand({
        db,
        uid: caller.uid,
      });
      res.status(200).json(exportPayload);
    } catch (error: any) {
      sendHttpError(res, error, req);
    }
  });

  // Server-Authoritative UK GDPR Self-Service Account Deletion (Task 11)
  app.post("/api/account/gdpr/delete-account", requireAuth, paymentLimiter, async (req, res) => {
    try {
      const caller = (req as any).user;
      if (!db) {
        return res.status(503).json({ error: "Database service unavailable. Please try again shortly." });
      }
      let authClient: any = null;
      try {
        authClient = admin.auth();
      } catch {
        authClient = null;
      }
      const result = await executeSelfServiceAccountDeletionCommand({
        db,
        authClient,
        uid: caller.uid,
        email: caller.email,
        confirmationText: req.body?.confirmationText,
        reason: req.body?.reason,
      });
      // Propagate anonymized revocation notice to third-party AI partners
      try {
        await emitPartnerRevocationNoticeForTenant(
          db,
          caller.uid,
          "UK GDPR Article 17 self-service account erasure"
        );
      } catch {
        // Non-blocking audit notice; deletion already succeeded
      }
      res.status(200).json(result);
    } catch (error: any) {
      sendHttpError(res, error, req);
    }
  });

  // Slice 1 P0 #1: Server-Authoritative Platform Terms & Privacy Acceptance
  app.post("/api/account/accept-terms", requireAuth, paymentLimiter, async (req, res) => {
    try {
      const caller = (req as any).user;
      if (!db) {
        if (req.body?.compulsoryAgreed !== true) {
          throw new BadRequestError("You must accept the compulsory Terms & Conditions and Privacy Policy to continue.");
        }
        const nowIso = new Date().toISOString();
        return res.status(200).json({
          success: true,
          uid: caller.uid,
          termsAcceptedVersion: typeof req.body?.termsVersion === "string" && req.body.termsVersion.trim() ? req.body.termsVersion.trim().slice(0, 40) : "2026.2",
          termsAcceptedAt: nowIso,
          marketingOptIn: Boolean(req.body?.marketingOptIn),
          partnerDataSharingOptIn: Boolean(req.body?.partnerDataSharingOptIn),
          fallbackToClient: true,
        });
      }
      const clientIp = normalizeIpForRateLimiting(req.ip || req.socket.remoteAddress);
      const result = await executeAcceptTermsCommand({
        db,
        caller,
        rawInput: req.body,
        clientIp,
        userAgent: typeof req.headers["user-agent"] === "string" ? req.headers["user-agent"] : "Web",
      });
      res.status(200).json(result);
    } catch (error: any) {
      sendHttpError(res, error, req);
    }
  });

  // Phase C12: Server-Authoritative Verification Document Submission
  app.post("/api/account/verification-docs", requireAuth, async (req, res) => {
    try {
      const caller = (req as any).user;
      if (!db) {
        return res.status(503).json({ error: "Database service unavailable." });
      }
      const result = await executeSubmitVerificationDocumentCommand({
        db,
        identity: caller,
        rawInput: req.body,
      });
      res.status(200).json(result);
    } catch (error: any) {
      sendHttpError(res, error, req);
    }
  });

  // Slice 1 P1 #8: Server-Authoritative Verification Document Expiry & 30-Day Warning Sync
  app.post("/api/account/sync-expired-docs", requireAuth, async (req, res) => {
    try {
      const caller = (req as any).user;
      if (!db) {
        return res.status(503).json({ error: "Database service unavailable." });
      }
      const result = await executeSyncExpiredVerificationDocsCommand({
        db,
        caller,
      });
      res.status(200).json(result);
    } catch (error: any) {
      sendHttpError(res, error, req);
    }
  });

  // Phase C13: Server-Authoritative Video Credential Verification Submission (Private + Public Profile Sync)
  app.post("/api/account/video-verification", requireAuth, async (req, res) => {
    try {
      const caller = (req as any).user;
      if (!db) {
        return res.status(503).json({ error: "Database service unavailable." });
      }
      const result = await executeSubmitVideoVerificationCommand({
        db,
        identity: caller,
        rawInput: req.body,
      });
      res.status(200).json(result);
    } catch (error: any) {
      sendHttpError(res, error, req);
    }
  });

  // Slice 1 P1 #9: Server-Authoritative Video Verification Removal (Private + Public Profile)
  app.post("/api/account/remove-video-verification", requireAuth, async (req, res) => {
    try {
      const caller = (req as any).user;
      if (!db) {
        return res.status(503).json({ error: "Database service unavailable." });
      }
      const result = await executeRemoveVideoVerificationCommand({
        db,
        caller,
      });
      res.status(200).json(result);
    } catch (error: any) {
      sendHttpError(res, error, req);
    }
  });

  // Slice 1 P0 #4: Server-Authoritative Business Team Management Endpoints
  app.get("/api/business/team", requireAuth, async (req, res) => {
    try {
      const caller = (req as any).user;
      if (!db) {
        return res.status(503).json({ error: "Database service unavailable." });
      }
      const result = await executeListBusinessTeamCommand({ db, caller });
      res.status(200).json(result);
    } catch (error: any) {
      sendHttpError(res, error, req);
    }
  });

  app.post("/api/business/team/invite", requireAuth, paymentLimiter, async (req, res) => {
    try {
      const caller = (req as any).user;
      if (!db) {
        return res.status(503).json({ error: "Database service unavailable." });
      }
      const result = await executeSendBusinessTeamInviteCommand({
        db,
        caller,
        email: req.body?.email,
        appOrigin: getAuthoritativeAppUrl(),
      });
      res.status(201).json(result);
    } catch (error: any) {
      sendHttpError(res, error, req);
    }
  });

  app.delete("/api/business/team/invitations/:invitationId", requireAuth, async (req, res) => {
    try {
      const caller = (req as any).user;
      if (!db) {
        return res.status(503).json({ error: "Database service unavailable." });
      }
      const result = await executeRevokeBusinessTeamInviteCommand({
        db,
        caller,
        invitationId: req.params.invitationId,
      });
      res.status(200).json(result);
    } catch (error: any) {
      sendHttpError(res, error, req);
    }
  });

  app.post("/api/business/team/invitations/:invitationId/accept", requireAuth, async (req, res) => {
    try {
      const caller = (req as any).user;
      if (!db) {
        return res.status(503).json({ error: "Database service unavailable." });
      }
      const result = await executeAcceptBusinessTeamInviteCommand({
        db,
        caller,
        invitationId: req.params.invitationId,
        token: req.body?.token,
      });
      res.status(200).json(result);
    } catch (error: any) {
      sendHttpError(res, error, req);
    }
  });

  app.delete("/api/business/team/members/:memberUid", requireAuth, async (req, res) => {
    try {
      const caller = (req as any).user;
      if (!db) {
        return res.status(503).json({ error: "Database service unavailable." });
      }
      const result = await executeRemoveBusinessTeamMemberCommand({
        db,
        caller,
        memberUid: req.params.memberUid,
      });
      res.status(200).json(result);
    } catch (error: any) {
      sendHttpError(res, error, req);
    }
  });

  // Server-Authoritative Quote Acceptance Route (Task 4 Single Canonical Authority)
  app.post("/api/jobs/:jobId/accept-quote", requireAuth, async (req, res) => {
    try {
      const { jobId } = req.params;
      if (!db) throw new BadRequestError("Database not initialized");

      const identity = await resolveTrustedCanonicalIdentity(req as any, async (uid) => {
        const profileSnap = await db!.collection("users").doc(uid).get();
        return profileSnap.exists ? (profileSnap.data() || null) : null;
      });

      const rawPayload = { ...(req.body || {}) };
      const idempotencyKey =
        (req.headers["x-idempotency-key"] as string) ||
        (req.headers["idempotency-key"] as string) ||
        rawPayload.idempotencyKey ||
        "";
      delete rawPayload.idempotencyKey;

      const quoteId = rawPayload.quoteId;

      const result = await executeAcceptQuoteCommand({
        db,
        identity,
        jobId,
        quoteId,
        rawPayload,
        idempotencyKey,
        messagingClient: getFirebaseMessagingClient(),
      });

      res.status(result.wasReplayed ? 200 : 200).json({
        success: true,
        jobId: result.jobId,
        quoteId: result.quoteId,
        status: result.status,
        acceptedTradespersonId: result.acceptedTradespersonId,
        scheduledDate: result.scheduledDate,
        verificationPin: result.verificationPin,
        isConfirmedByTradesperson: result.isConfirmedByTradesperson,
        wasReplayed: result.wasReplayed,
      });
    } catch (error: any) {
      console.error("Quote Acceptance Error:", error);
      sendHttpError(res, error, req);
    }
  });

  // Server-Authoritative Canonical Job Lifecycle Routes (Task 5)
  const handleJobLifecycleRoute = (commandType: "StartJob" | "CompleteJob" | "CancelJob" | "RaiseJobDispute") => {
    return async (req: express.Request, res: express.Response) => {
      try {
        const { jobId } = req.params;
        if (!db) throw new BadRequestError("Database service is not initialized");

        const identity = await resolveTrustedCanonicalIdentity(req as any, async (uid) => {
          const profileSnap = await db!.collection("users").doc(uid).get();
          return profileSnap.exists ? (profileSnap.data() || null) : null;
        });

        const rawPayload = { ...(req.body || {}) };
        const idempotencyKey =
          (req.headers["x-idempotency-key"] as string) ||
          (req.headers["idempotency-key"] as string) ||
          rawPayload.idempotencyKey ||
          "";
        delete rawPayload.idempotencyKey;

        const result = await executeJobLifecycleCommand({
          db,
          identity,
          command: {
            type: commandType,
            payload: {
              ...rawPayload,
              jobId,
            },
          },
          idempotencyKey: idempotencyKey || `job_${commandType.toLowerCase()}_${jobId}_${identity.uid}`,
          strictTraderProfileRequired: commandType === "StartJob",
          stripe: commandType === "CancelJob" ? getOptionalStripeClient() : undefined,
          messagingClient: getFirebaseMessagingClient(),
        });

        res.status(200).json({
          success: true,
          commandType: result.commandType,
          jobId: result.jobId,
          status: result.status,
          job: result.job,
          wasReplayed: result.wasReplayed,
        });
      } catch (error: any) {
        console.error(`Job Lifecycle Command '${commandType}' Error:`, error);
        sendHttpError(res, error, req);
      }
    };
  };

  app.post("/api/jobs/:jobId/start", requireAuth, handleJobLifecycleRoute("StartJob"));
  app.post("/api/jobs/:jobId/complete", requireAuth, handleJobLifecycleRoute("CompleteJob"));
  app.post("/api/jobs/:jobId/cancel", requireAuth, handleJobLifecycleRoute("CancelJob"));
  app.post("/api/jobs/:jobId/dispute", requireAuth, handleJobLifecycleRoute("RaiseJobDispute"));

  // Server-Authoritative Job Edit with Atomic Public Card Projection Sync (AT-CJ-JOB-07)
  app.post("/api/jobs/:jobId/update", requireAuth, generalLimiter, async (req, res) => {
    try {
      const { jobId } = req.params;
      if (!db) return res.status(503).json({ error: "Database service unavailable" });

      let trustedProfile: Record<string, any> | null = null;
      const identity = await resolveTrustedCanonicalIdentity(req as any, async (uid) => {
        const profileSnap = await db!.collection("users").doc(uid).get();
        trustedProfile = profileSnap.exists ? (profileSnap.data() || null) : null;
        return trustedProfile;
      });

      const platformConfig = await getCachedConfig("global");
      const globalTiers = await getCachedConfig("global_tiers");
      const quota = resolveCreateJobQuota(trustedProfile, platformConfig, globalTiers);

      const result = await executeUpdateJobCommand({
        db,
        identity,
        jobId,
        rawPayload: req.body || {},
        quota,
      });

      // When a held draft emergency job is switched to Free Standard ASAP, publish Wave 1 alerts immediately
      if (req.body?.switchDraftToStandardAsap === true && result.job?.status === "open") {
        const messagingClient = getFirebaseMessagingClient();
        void distributeJobLeadsAuthoritative({
          db,
          jobId,
          jobData: result.job,
          callerUid: identity.uid,
          maxRecipients: 25,
          wave: 1,
          dispatchFcmPush: (payload) => dispatchAuthoritativeFcmPush(db!, messagingClient, payload),
        }).catch((err) => {
          console.warn(`[DraftToStandardDispatch] Non-blocking dispatch failed for job ${jobId}:`, err);
        });
      }

      return res.json({
        success: true,
        ...result,
      });
    } catch (error: any) {
      console.error("Job Update Error:", error);
      sendHttpError(res, error, req);
    }
  });

  // Server-Authoritative Job Delete / Archive with Atomic Public Card Cleanup (Slice 3)
  app.post("/api/jobs/:jobId/delete", requireAuth, generalLimiter, async (req, res) => {
    try {
      const { jobId } = req.params;
      if (!db) return res.status(503).json({ error: "Database service unavailable" });

      const identity = await resolveTrustedCanonicalIdentity(req as any, async (uid) => {
        const profileSnap = await db!.collection("users").doc(uid).get();
        return profileSnap.exists ? (profileSnap.data() || null) : null;
      });

      const mode = req.body?.mode === "archive" ? "archive" : "delete";
      const result = await executeDeleteJobCommand({
        db,
        identity,
        jobId,
        mode,
      });

      return res.json({
        success: true,
        ...result,
      });
    } catch (error: any) {
      console.error("Job Delete/Archive Error:", error);
      sendHttpError(res, error, req);
    }
  });

  // Server-Authoritative Job Scheduling & Reschedule with Atomic Trader Calendar Sync (Slice 3)
  app.post("/api/jobs/:jobId/schedule-action", requireAuth, generalLimiter, async (req, res) => {
    try {
      const { jobId } = req.params;
      if (!db) return res.status(503).json({ error: "Database service unavailable" });

      const identity = await resolveTrustedCanonicalIdentity(req as any, async (uid) => {
        const profileSnap = await db!.collection("users").doc(uid).get();
        return profileSnap.exists ? (profileSnap.data() || null) : null;
      });

      const result = await executeJobScheduleActionCommand({
        db,
        identity,
        jobId,
        action: req.body?.action,
        proposedDate: req.body?.proposedDate,
        reason: req.body?.reason,
        messagingClient: getFirebaseMessagingClient(),
      });

      return res.json(result);
    } catch (error: any) {
      console.error("Job Schedule Action Error:", error);
      sendHttpError(res, error, req);
    }
  });

  // Two-Step Completion Sign-Off Request by Assigned Tradesperson (Phase 3)
  app.post("/api/jobs/:jobId/request-completion", requireAuth, generalLimiter, async (req, res) => {
    try {
      const { jobId } = req.params;
      if (!db) return res.status(503).json({ error: "Database service unavailable" });

      const identity = await resolveTrustedCanonicalIdentity(req as any, async (uid) => {
        const profileSnap = await db!.collection("users").doc(uid).get();
        return profileSnap.exists ? (profileSnap.data() || null) : null;
      });

      const result = await executeRequestCompletionSignOffCommand({
        db,
        identity,
        jobId,
        completionNotes: req.body?.completionNotes,
        messagingClient: getFirebaseMessagingClient(),
      });

      return res.json(result);
    } catch (error: any) {
      console.error("Job Completion Sign-Off Request Error:", error);
      sendHttpError(res, error, req);
    }
  });

  // Server-Authoritative Canonical CreateJob Command Route (Task 2)
  app.post("/api/jobs/create", requireAuth, async (req, res) => {
    try {
      if (!db) throw new BadRequestError("Database service is not initialized");

      let trustedProfile: Record<string, any> | null = null;
      const identity = await resolveTrustedCanonicalIdentity(req as any, async (uid) => {
        const profileSnap = await db!.collection("users").doc(uid).get();
        trustedProfile = profileSnap.exists ? (profileSnap.data() || null) : null;
        return trustedProfile;
      });

      const platformConfig = await getCachedConfig("global");
      const globalTiers = await getCachedConfig("global_tiers");

      const rawPayload = { ...(req.body || {}) };
      // Accept idempotency key from header or extract from body before validation
      const idempotencyKey =
        (req.headers["x-idempotency-key"] as string) ||
        (req.headers["idempotency-key"] as string) ||
        rawPayload.idempotencyKey ||
        "";
      delete rawPayload.idempotencyKey;

      const quota = resolveCreateJobQuota(trustedProfile, platformConfig, globalTiers);

      const result = await executeCreateJobCommand({
        db,
        identity,
        rawPayload,
        idempotencyKey,
        quota,
      });

      // Server-side automatic Wave 1 lead distribution on freshly created open jobs
      // (skip draft jobs held for Stripe boost payment until webhook confirms payment)
      if (!result.wasReplayed && db && result.job.status !== "draft") {
        const messagingClient = getFirebaseMessagingClient();
        void distributeJobLeadsAuthoritative({
          db,
          jobId: result.jobId,
          jobData: result.job,
          callerUid: identity.uid,
          maxRecipients: 25,
          wave: 1,
          dispatchFcmPush: (payload) => dispatchAuthoritativeFcmPush(db!, messagingClient, payload),
        }).catch((err) => {
          console.warn(`[AutoLeadDistribution] Non-blocking dispatch failed for job ${result.jobId}:`, err);
        });
      }

      res.status(result.wasReplayed ? 200 : 201).json({
        success: true,
        jobId: result.jobId,
        status: result.job.status,
        job: result.job,
        wasReplayed: result.wasReplayed,
      });
    } catch (error: any) {
      console.error("Server Job Creation Error:", error);
      sendHttpError(res, error, req);
    }
  });

  // Authoritative Emergency Service Policy, Profile-Wide 1/Mo Direct Allowance & Live Add-On Config
  app.get("/api/jobs/emergency-allowance", requireAuth, async (req, res) => {
    try {
      const userId = (req as any).user.uid;
      if (!db) {
        const fallback = computeEmergencyAllowanceState(0, 2, getUtcMonthKey(), {
          emergencyRequiresPaidUpgrade: true,
          directUsed: 0,
          directLimit: 1,
        });
        return res.json({
          ...fallback,
          emergencyBoostPrice: DEFAULT_EMERGENCY_BOOST_PRICE_GBP,
          instantMatchPrice: DEFAULT_INSTANT_MATCH_PRICE_GBP,
          emergencyBoostEnabled: true,
          instantMatchEnabled: true,
          emergencyBoostDurationHours: DEFAULT_EMERGENCY_BOOST_DURATION_HOURS,
          emergencyBoostMaxRecipients: DEFAULT_EMERGENCY_BOOST_MAX_RECIPIENTS,
          emergencyBoostExtraRadiusMiles: DEFAULT_EMERGENCY_BOOST_EXTRA_RADIUS_MILES,
        });
      }

      const platformConfig = await getCachedConfig("global");
      const emergencyRequiresPaidUpgrade = resolveEmergencyRequiresPaidUpgrade(platformConfig);
      const directLimit = resolveDirectEmergencyMonthlyLimit(platformConfig);
      const freeLimit = resolveFreeMonthlyEmergencyLimit(platformConfig);
      const monthKey = getUtcMonthKey();
      const quotaSnap = await db
        .collection(EMERGENCY_QUOTA_COLLECTION)
        .doc(getEmergencyQuotaDocId(userId, monthKey))
        .get();
      const quotaData = quotaSnap.exists ? (quotaSnap.data() || {}) : {};
      const used = Math.max(0, Number(quotaData.count || 0));
      const directUsed = Math.max(0, Number(quotaData.directCount || 0));
      const allowance = computeEmergencyAllowanceState(used, freeLimit, monthKey, {
        emergencyRequiresPaidUpgrade,
        directUsed,
        directLimit,
      });

      return res.json({
        ...allowance,
        emergencyBoostPrice: resolveEmergencyBoostPriceGbp(platformConfig),
        instantMatchPrice: resolveInstantMatchPriceGbp(platformConfig),
        emergencyBoostEnabled: isEmergencyBoostEnabled(platformConfig),
        instantMatchEnabled: isInstantMatchEnabled(platformConfig),
        emergencyBoostDurationHours: resolveEmergencyBoostDurationHours(platformConfig),
        emergencyBoostMaxRecipients: resolveEmergencyBoostMaxRecipients(platformConfig),
        emergencyBoostExtraRadiusMiles: resolveEmergencyBoostExtraRadiusMiles(platformConfig),
      });
    } catch (error: any) {
      const errMsg = String(error?.message || error || "");
      if (
        error?.code === 7 ||
        errMsg.includes("PERMISSION_DENIED") ||
        errMsg.includes("Missing or insufficient permissions")
      ) {
        console.warn(
          "[/api/jobs/emergency-allowance] Server Admin SDK lacks Firestore IAM permissions in this preview environment. Signaling client SDK fallback."
        );
        return res.status(503).json({
          error: "Server Firestore permissions unavailable in this preview environment.",
          fallbackToClient: true,
        });
      }
      console.error("Emergency Allowance Check Error:", error);
      return sendHttpError(res, error, req);
    }
  });

  // Privacy-Safe Pre-Checkout Local Emergency Supply Check (returns aggregate counts ONLY — zero trader PII)
  app.post("/api/jobs/emergency-supply-check", requireAuth, postcodeLimiter, async (req, res) => {
    try {
      const userId = (req as any).user.uid;
      const rawCategory = typeof req.body?.category === "string" ? req.body.category.trim().slice(0, 100) : "";
      const rawSubCategory = typeof req.body?.subCategory === "string" ? req.body.subCategory.trim().slice(0, 120) : "";
      const rawPostcode = typeof req.body?.postcode === "string" ? req.body.postcode.trim().toUpperCase().slice(0, 16) : "";
      const rawTitle = typeof req.body?.title === "string" ? req.body.title.trim().slice(0, 160) : "";
      const rawDescription = typeof req.body?.description === "string" ? req.body.description.trim().slice(0, 400) : "";
      const parsedLat = Number(req.body?.lat);
      const parsedLng = Number(req.body?.lng);

      if (!rawCategory || !rawPostcode) {
        return res.status(400).json({ error: "Both category and postcode are required to check local emergency availability." });
      }
      if (!db) {
        return res.json({
          eligibleBoostProsCount: 0,
          eligibleInstantMatchProsCount: 0,
          canBookEmergencyBoost: false,
          canBookInstantMatch: false,
          boostExtraRadiusMiles: DEFAULT_EMERGENCY_BOOST_EXTRA_RADIUS_MILES,
        });
      }

      const supply = await countEligibleEmergencyLocalPros({
        db,
        callerUid: userId,
        category: rawCategory,
        subCategory: rawSubCategory || undefined,
        title: rawTitle || undefined,
        description: rawDescription || undefined,
        postcode: rawPostcode,
        lat: Number.isFinite(parsedLat) ? parsedLat : null,
        lng: Number.isFinite(parsedLng) ? parsedLng : null,
      });

      return res.json(supply);
    } catch (error: any) {
      const errMsg = String(error?.message || error || "");
      if (
        error?.code === 7 ||
        errMsg.includes("PERMISSION_DENIED") ||
        errMsg.includes("Missing or insufficient permissions")
      ) {
        console.warn(
          "[/api/jobs/emergency-supply-check] Server Admin SDK lacks Firestore IAM permissions in this preview environment."
        );
        return res.status(503).json({
          error: "Server Firestore permissions unavailable in this preview environment.",
          fallbackToClient: true,
        });
      }
      console.error("Emergency Supply Check Error:", error);
      return sendHttpError(res, error, req);
    }
  });

  // Server-Authoritative Canonical Quote Commands Route (Task 3)
  app.post("/api/quotes/command", requireAuth, async (req, res) => {
    try {
      if (!db) throw new BadRequestError("Database service is not initialized");

      let trustedProfile: Record<string, any> | null = null;
      const identity = await resolveTrustedCanonicalIdentity(req as any, async (uid) => {
        const profileSnap = await db!.collection("users").doc(uid).get();
        trustedProfile = profileSnap.exists ? (profileSnap.data() || null) : null;
        return trustedProfile;
      });

      const rawBody = { ...(req.body || {}) };
      const commandType = rawBody.type;
      const rawPayload = rawBody.payload || {};

      if (!commandType) {
        throw new BadRequestError("Quote command 'type' is required (e.g. 'CreateQuote', 'UpdateQuote', 'WithdrawQuote', 'RejectQuote', 'RequestRequote', 'RespondToRequote').");
      }

      // Extract idempotency key from headers or payload
      const idempotencyKey =
        (req.headers["x-idempotency-key"] as string) ||
        (req.headers["idempotency-key"] as string) ||
        rawBody.idempotencyKey ||
        rawPayload.idempotencyKey ||
        "";

      delete rawPayload.idempotencyKey;
      delete rawBody.idempotencyKey;

      const trimmedIdempotencyKey = typeof idempotencyKey === "string" ? idempotencyKey.trim() : "";
      if (!trimmedIdempotencyKey || trimmedIdempotencyKey.length < 8 || trimmedIdempotencyKey.length > 200) {
        throw new BadRequestError("Idempotency key is required and must be between 8 and 200 characters.");
      }

      const result = await executeQuoteCommand({
        db,
        identity,
        command: {
          type: commandType,
          payload: rawPayload,
        },
        idempotencyKey: trimmedIdempotencyKey,
        messagingClient: getFirebaseMessagingClient(),
      });

      res.status(result.wasReplayed ? 200 : (commandType === "CreateQuote" ? 201 : 200)).json({
        success: true,
        commandType: result.commandType,
        quoteId: result.quoteId,
        jobId: result.jobId,
        status: result.status,
        quote: result.quote,
        wasReplayed: result.wasReplayed,
      });
    } catch (error: any) {
      console.error("Quote Command Execution Error:", error);
      sendHttpError(res, error, req);
    }
  });

  // Server-Authoritative Trader Invitation on Existing Open Job (Stage 1B)
  app.post("/api/jobs/:jobId/invite-trader", requireAuth, async (req, res) => {
    try {
      if (!db) throw new BadRequestError("Database service is not initialized");
      const identity = await resolveTrustedCanonicalIdentity(req as any, async (uid) => {
        const profileSnap = await db!.collection("users").doc(uid).get();
        return profileSnap.exists ? (profileSnap.data() || null) : null;
      });
      const result = await executeInviteTraderToJobCommand({
        db,
        identity,
        jobId: req.params.jobId,
        traderId: req.body?.traderId,
        claimedDealId: req.body?.claimedDealId || null,
      });
      res.status(200).json(result);
    } catch (error: any) {
      console.error("Invite Trader Command Error:", error);
      sendHttpError(res, error, req);
    }
  });

  // Server-Authoritative Decline Direct Job Invite (Phase A6)
  app.post("/api/jobs/:jobId/decline-invite", requireAuth, async (req, res) => {
    try {
      if (!db) throw new BadRequestError("Database service is not initialized");
      const identity = await resolveTrustedCanonicalIdentity(req as any, async (uid) => {
        const profileSnap = await db!.collection("users").doc(uid).get();
        return profileSnap.exists ? (profileSnap.data() || null) : null;
      });
      const result = await executeDeclineJobInviteCommand({
        db,
        identity,
        jobId: req.params.jobId,
        reason: req.body?.reason,
        note: req.body?.note,
      });
      res.status(200).json(result);
    } catch (error: any) {
      console.error("Decline Job Invite Command Error:", error);
      sendHttpError(res, error, req);
    }
  });

  // Server-Authoritative Open Direct Job to Public Marketplace (Phase A6)
  app.post("/api/jobs/:jobId/open-to-public", requireAuth, async (req, res) => {
    try {
      if (!db) throw new BadRequestError("Database service is not initialized");
      const identity = await resolveTrustedCanonicalIdentity(req as any, async (uid) => {
        const profileSnap = await db!.collection("users").doc(uid).get();
        return profileSnap.exists ? (profileSnap.data() || null) : null;
      });
      const result = await executeOpenDirectJobToPublicCommand({
        db,
        identity,
        jobId: req.params.jobId,
      });
      res.status(200).json(result);
    } catch (error: any) {
      console.error("Open Direct Job To Public Command Error:", error);
      sendHttpError(res, error, req);
    }
  });

  // Server-Authoritative BOM Material Order Placement (Stage 1B / Phase B11)
  app.post("/api/bom/orders", requireAuth, async (req, res) => {
    try {
      if (!db) throw new BadRequestError("Database service is not initialized");
      const identity = await resolveTrustedCanonicalIdentity(req as any, async (uid) => {
        const profileSnap = await db!.collection("users").doc(uid).get();
        return profileSnap.exists ? (profileSnap.data() || null) : null;
      });
      const orderRecord = await executeCreateBomOrderCommand({
        db,
        identity,
        payload: req.body,
      });
      res.status(201).json({ success: true, order: orderRecord });
    } catch (error: any) {
      console.error("BOM Order Creation Error:", error);
      sendHttpError(res, error, req);
    }
  });

  // Server-Authoritative BOM Order Fulfillment Status Update (Phase B11)
  app.patch("/api/bom/orders/:orderId/status", requireAuth, async (req, res) => {
    try {
      if (!db) throw new BadRequestError("Database service is not initialized");
      const identity = await resolveTrustedCanonicalIdentity(req as any, async (uid) => {
        const profileSnap = await db!.collection("users").doc(uid).get();
        return profileSnap.exists ? (profileSnap.data() || null) : null;
      });
      const result = await updateBomOrderStatusCommand({
        db,
        identity,
        orderId: req.params.orderId,
        input: req.body || {},
      });
      res.status(200).json(result);
    } catch (error: any) {
      console.error("BOM Order Status Update Error:", error);
      sendHttpError(res, error, req);
    }
  });

  // Server-Authoritative BOM-to-Property-Passport Digital Twin Sync (Phase 5 / P5-01)
  app.post("/api/bom/orders/:orderId/sync-passport", requireAuth, generalLimiter, async (req, res) => {
    try {
      if (!db) throw new BadRequestError("Database service is not initialized");
      const identity = await resolveTrustedCanonicalIdentity(req as any, async (uid) => {
        const profileSnap = await db!.collection("users").doc(uid).get();
        return profileSnap.exists ? (profileSnap.data() || null) : null;
      });
      const result = await syncBomOrderToPropertyPassportCommand({
        db,
        identity,
        orderId: req.params.orderId,
        input: req.body || {},
      });
      res.status(200).json(result);
    } catch (error: any) {
      console.error("BOM Order Property Passport Sync Error:", error);
      sendHttpError(res, error, req);
    }
  });

  // Supply Network Phase 1: Collaborative BOM Draft Update (Homeowner or Trader)
  app.post("/api/jobs/:jobId/bom/draft-update", requireAuth, generalLimiter, async (req, res) => {
    try {
      if (!db) throw new BadRequestError("Database service is not initialized");
      const identity = await resolveTrustedCanonicalIdentity(req as any, async (uid) => {
        const profileSnap = await db!.collection("users").doc(uid).get();
        return profileSnap.exists ? (profileSnap.data() || null) : null;
      });
      const result = await executeUpdateBomDraftCommand({
        db,
        identity,
        jobId: req.params.jobId,
        payload: req.body || {},
      });
      res.status(200).json(result);
    } catch (error: any) {
      console.error("BOM Draft Update Error:", error);
      sendHttpError(res, error, req);
    }
  });

  // Supply Network Phase 1: Tradesperson 1-Tap Technical Compatibility Spec-Check
  app.post("/api/jobs/:jobId/bom/spec-check", requireAuth, generalLimiter, async (req, res) => {
    try {
      if (!db) throw new BadRequestError("Database service is not initialized");
      const identity = await resolveTrustedCanonicalIdentity(req as any, async (uid) => {
        const profileSnap = await db!.collection("users").doc(uid).get();
        return profileSnap.exists ? (profileSnap.data() || null) : null;
      });
      const result = await executeTraderBomSpecCheckCommand({
        db,
        identity,
        jobId: req.params.jobId,
        payload: req.body || {},
      });
      res.status(200).json(result);
    } catch (error: any) {
      console.error("BOM Spec Check Error:", error);
      sendHttpError(res, error, req);
    }
  });

  // Supply Network Phase 1: Digital Showroom / Branch Visit Pass (Hold Order Before Paying)
  app.post("/api/jobs/:jobId/bom/showroom-pass", requireAuth, generalLimiter, async (req, res) => {
    try {
      if (!db) throw new BadRequestError("Database service is not initialized");
      const identity = await resolveTrustedCanonicalIdentity(req as any, async (uid) => {
        const profileSnap = await db!.collection("users").doc(uid).get();
        return profileSnap.exists ? (profileSnap.data() || null) : null;
      });
      const passOrder = await executeCreateShowroomPassCommand({
        db,
        identity,
        jobId: req.params.jobId,
        payload: req.body || {},
      });
      res.status(201).json({ success: true, order: passOrder });
    } catch (error: any) {
      console.error("BOM Showroom Pass Error:", error);
      sendHttpError(res, error, req);
    }
  });

  // Supply Network Phase 1: Record Homeowner In-Store Self-Purchase + Receipt Sync
  app.post("/api/bom/orders/:orderId/self-purchase", requireAuth, generalLimiter, async (req, res) => {
    try {
      if (!db) throw new BadRequestError("Database service is not initialized");
      const identity = await resolveTrustedCanonicalIdentity(req as any, async (uid) => {
        const profileSnap = await db!.collection("users").doc(uid).get();
        return profileSnap.exists ? (profileSnap.data() || null) : null;
      });
      const result = await executeRecordSelfPurchaseCommand({
        db,
        identity,
        orderId: req.params.orderId,
        payload: req.body || {},
      });
      res.status(200).json(result);
    } catch (error: any) {
      console.error("BOM Self-Purchase Recording Error:", error);
      sendHttpError(res, error, req);
    }
  });

  // Supply Network Phase 1: 2-Step Handover — Confirm Materials Are Safely On Site
  app.post("/api/bom/orders/:orderId/confirm-on-site", requireAuth, generalLimiter, async (req, res) => {
    try {
      if (!db) throw new BadRequestError("Database service is not initialized");
      const identity = await resolveTrustedCanonicalIdentity(req as any, async (uid) => {
        const profileSnap = await db!.collection("users").doc(uid).get();
        return profileSnap.exists ? (profileSnap.data() || null) : null;
      });
      const result = await executeConfirmMaterialsOnSiteCommand({
        db,
        identity,
        orderId: req.params.orderId,
        payload: req.body || {},
      });
      res.status(200).json(result);
    } catch (error: any) {
      console.error("BOM On-Site Confirmation Error:", error);
      sendHttpError(res, error, req);
    }
  });

  // Supply Network Phase 2: Real Stripe Checkout Session for BOM Escrow Funding & Upgrade Delta
  app.post("/api/bom/orders/:orderId/checkout-session", requireAuth, paymentLimiter, paymentAttemptAbuseLimiter, async (req, res) => {
    try {
      if (!db) throw new BadRequestError("Database service is not initialized");
      const identity = await resolveTrustedCanonicalIdentity(req as any, async (uid) => {
        const profileSnap = await db!.collection("users").doc(uid).get();
        return profileSnap.exists ? (profileSnap.data() || null) : null;
      });
      const stripe = getStripe();
      const result = await createBomCheckoutSessionCommand({
        db,
        stripeClient: stripe,
        identity,
        orderId: req.params.orderId,
        originUrl: getAuthoritativeAppUrl(),
        payload: req.body || {},
      });
      res.status(200).json(result);
    } catch (error: any) {
      console.error("BOM Stripe Checkout Error:", error);
      sendHttpError(res, error, req);
    }
  });

  // Supply Network Phase 2: Manual/Retry Just-in-Time Category 84 Courier Publication (when order is ready_for_pickup)
  app.post("/api/bom/orders/:orderId/publish-courier", requireAuth, generalLimiter, async (req, res) => {
    try {
      if (!db) throw new BadRequestError("Database service is not initialized");
      const identity = await resolveTrustedCanonicalIdentity(req as any, async (uid) => {
        const profileSnap = await db!.collection("users").doc(uid).get();
        return profileSnap.exists ? (profileSnap.data() || null) : null;
      });
      const orderSnap = await db.collection("bom_orders").doc(String(req.params.orderId || "").trim()).get();
      if (!orderSnap.exists) throw new NotFoundError("BOM order not found.");
      const orderData = orderSnap.data() || {};
      const isParticipant =
        identity.uid === orderData.homeownerId || identity.uid === orderData.tradespersonId;
      const isAdmin = identity.accountType === "admin" || (identity as any).isAdmin === true;
      if (!isAdmin && !isParticipant) {
        throw new ForbiddenError("Only participants of this materials order can publish courier dispatch.");
      }
      const result = await publishJustInTimeCourierJob({
        db,
        orderId: req.params.orderId,
        actorUid: identity.uid,
        bayReference: typeof req.body?.bayReference === "string" ? req.body.bayReference.slice(0, 120) : undefined,
      });
      res.status(200).json(result);
    } catch (error: any) {
      console.error("BOM Publish Courier Error:", error);
      sendHttpError(res, error, req);
    }
  });

  // Supply Network Phase 2: 1-Tap Switch Uncollected Self-Collect Order to Express Category 84 Courier
  app.post("/api/bom/orders/:orderId/switch-to-express-courier", requireAuth, generalLimiter, async (req, res) => {
    try {
      if (!db) throw new BadRequestError("Database service is not initialized");
      const identity = await resolveTrustedCanonicalIdentity(req as any, async (uid) => {
        const profileSnap = await db!.collection("users").doc(uid).get();
        return profileSnap.exists ? (profileSnap.data() || null) : null;
      });
      const result = await executeSwitchToExpressCourierCommand({
        db,
        identity,
        orderId: req.params.orderId,
        payload: req.body || {},
      });
      res.status(200).json(result);
    } catch (error: any) {
      console.error("BOM Switch to Express Courier Error:", error);
      sendHttpError(res, error, req);
    }
  });

  // Supply Network Phase 2: Buyer 1-Tap "All Good — Release Merchant Funds"
  app.post("/api/bom/orders/:orderId/confirm-inspection", requireAuth, generalLimiter, async (req, res) => {
    try {
      if (!db) throw new BadRequestError("Database service is not initialized");
      const identity = await resolveTrustedCanonicalIdentity(req as any, async (uid) => {
        const profileSnap = await db!.collection("users").doc(uid).get();
        return profileSnap.exists ? (profileSnap.data() || null) : null;
      });
      const result = await executeConfirmBomInspectionCommand({
        db,
        identity,
        orderId: req.params.orderId,
        stripeClient: process.env.STRIPE_SECRET_KEY ? getStripe() : null,
      });
      res.status(200).json(result);
    } catch (error: any) {
      console.error("BOM Confirm Inspection Error:", error);
      sendHttpError(res, error, req);
    }
  });

  // Supply Network Phase 2: Flag a Fair Line-Item Issue (Partial Hold Only — Undisputed Funds Unaffected)
  app.post("/api/bom/orders/:orderId/line-disputes", requireAuth, generalLimiter, async (req, res) => {
    try {
      if (!db) throw new BadRequestError("Database service is not initialized");
      const identity = await resolveTrustedCanonicalIdentity(req as any, async (uid) => {
        const profileSnap = await db!.collection("users").doc(uid).get();
        return profileSnap.exists ? (profileSnap.data() || null) : null;
      });
      const result = await executeFlagBomLineIssueCommand({
        db,
        identity,
        orderId: req.params.orderId,
        payload: req.body || {},
      });
      res.status(201).json(result);
    } catch (error: any) {
      console.error("BOM Flag Line-Item Issue Error:", error);
      sendHttpError(res, error, req);
    }
  });

  // Supply Network Phase 2: List Line-Item Disputes for a BOM Order (participant/admin scoped)
  app.get("/api/bom/orders/:orderId/line-disputes", requireAuth, generalLimiter, async (req, res) => {
    try {
      if (!db) throw new BadRequestError("Database service is not initialized");
      const identity = await resolveTrustedCanonicalIdentity(req as any, async (uid) => {
        const profileSnap = await db!.collection("users").doc(uid).get();
        return profileSnap.exists ? (profileSnap.data() || null) : null;
      });
      const cleanOrderId = String(req.params.orderId || "").trim();
      const orderSnap = await db.collection("bom_orders").doc(cleanOrderId).get();
      if (!orderSnap.exists) throw new NotFoundError("BOM order not found.");
      const orderData = orderSnap.data() || {};
      const isParticipant =
        identity.uid === orderData.homeownerId || identity.uid === orderData.tradespersonId;
      const isAdmin = identity.accountType === "admin" || (identity as any).isAdmin === true;
      if (!isAdmin && !isParticipant) {
        throw new ForbiddenError("Only participants of this materials order can view its line disputes.");
      }
      const disputesSnap = await db
        .collection("bom_line_disputes")
        .where("orderId", "==", cleanOrderId)
        .limit(50)
        .get();
      const disputes = disputesSnap.docs
        .map((d) => ({ id: d.id, ...d.data() }))
        .sort((a: any, b: any) => String(b.createdAt || "").localeCompare(String(a.createdAt || "")));
      res.status(200).json({ success: true, disputes });
    } catch (error: any) {
      console.error("BOM List Line Disputes Error:", error);
      sendHttpError(res, error, req);
    }
  });

  // Supply Network Phase 2: Resolve BOM Line-Item Dispute (Refund Without Return / Free Replacement / Dismiss & Release)
  app.post("/api/bom/line-disputes/:disputeId/resolve", requireAuth, generalLimiter, async (req, res) => {
    try {
      if (!db) throw new BadRequestError("Database service is not initialized");
      const identity = await resolveTrustedCanonicalIdentity(req as any, async (uid) => {
        const profileSnap = await db!.collection("users").doc(uid).get();
        return profileSnap.exists ? (profileSnap.data() || null) : null;
      });
      const result = await executeResolveBomLineDisputeCommand({
        db,
        identity,
        disputeId: req.params.disputeId,
        payload: req.body || {},
      });
      res.status(200).json(result);
    } catch (error: any) {
      console.error("BOM Resolve Line Dispute Error:", error);
      sendHttpError(res, error, req);
    }
  });

  // Supply Network Phase 2: Admin BOM Settlement Policy (Micro-Dispute Threshold, 24h Inspection & Readiness Config)
  app.get("/api/admin/bom/settlement-config", requireAdmin, generalLimiter, async (req, res) => {
    try {
      if (!db) throw new BadRequestError("Database service is not initialized");
      const config = await getBomSettlementConfig(db);
      res.status(200).json({ success: true, config });
    } catch (error: any) {
      console.error("BOM Settlement Config Fetch Error:", error);
      sendHttpError(res, error, req);
    }
  });

  app.post(
    "/api/admin/bom/settlement-config",
    requireAdmin,
    requireAdminTier("financial_operator", "updating BOM settlement policy"),
    requireAdminScope({ portal: "anytrader", permissions: ["manage_supply_network", "manage_billing"], actionLabel: "updating BOM settlement policy" }),
    generalLimiter,
    async (req, res) => {
      try {
        if (!db) throw new BadRequestError("Database service is not initialized");
        const identity = await resolveTrustedCanonicalIdentity(req as any, async (uid) => {
          const profileSnap = await db!.collection("users").doc(uid).get();
          return profileSnap.exists ? (profileSnap.data() || null) : null;
        });
        const config = await saveBomSettlementConfigCommand({
          db,
          identity,
          payload: req.body || {},
        });
        res.status(200).json({ success: true, config });
      } catch (error: any) {
        console.error("BOM Settlement Config Save Error:", error);
        sendHttpError(res, error, req);
      }
    }
  );

  // ============================================================================
  // Supply Network Phase 3: Partner Merchant Directory, Ranking, Magic-Link & Portal
  // ============================================================================

  // Ranked Active Partner Merchants for BOM Comparison (strictly sanitized public-safe payload)
  app.post("/api/bom/partner-merchants", requireAuth, generalLimiter, async (req, res) => {
    try {
      if (!db) throw new BadRequestError("Database service is not initialized");
      const body = req.body || {};
      const merchants = await rankPartnerMerchantsForBom({
        db,
        postcode: typeof body.postcode === "string" ? body.postcode : null,
        lat: typeof body.lat === "number" ? body.lat : null,
        lng: typeof body.lng === "number" ? body.lng : null,
        category: typeof body.category === "string" ? body.category : null,
        bomProfile: typeof body.bomProfile === "string" ? body.bomProfile : null,
        items: Array.isArray(body.items) ? body.items : [],
      });
      res.status(200).json({ success: true, merchants });
    } catch (error: any) {
      console.error("Ranked Partner Merchants Error:", error);
      sendHttpError(res, error, req);
    }
  });

  app.get("/api/bom/partner-merchants", requireAuth, generalLimiter, async (req, res) => {
    try {
      if (!db) throw new BadRequestError("Database service is not initialized");
      const merchants = await rankPartnerMerchantsForBom({
        db,
        postcode: typeof req.query.postcode === "string" ? req.query.postcode : null,
        category: typeof req.query.category === "string" ? req.query.category : null,
        bomProfile: typeof req.query.bomProfile === "string" ? req.query.bomProfile : null,
        items: [],
      });
      res.status(200).json({ success: true, merchants });
    } catch (error: any) {
      console.error("Ranked Partner Merchants GET Error:", error);
      sendHttpError(res, error, req);
    }
  });

  // 1-Tap Trader/Homeowner Response to Merchant Substitute SKU Proposal
  app.post("/api/bom/orders/:orderId/substitute-response", requireAuth, generalLimiter, async (req, res) => {
    try {
      if (!db) throw new BadRequestError("Database service is not initialized");
      const identity = await resolveTrustedCanonicalIdentity(req as any, async (uid) => {
        const profileSnap = await db!.collection("users").doc(uid).get();
        return profileSnap.exists ? (profileSnap.data() || null) : null;
      });
      const result = await executeRespondToSubstituteProposalCommand({
        db,
        identity,
        orderId: req.params.orderId,
        payload: req.body || {},
      });
      res.status(200).json(result);
    } catch (error: any) {
      console.error("BOM Substitute Response Error:", error);
      sendHttpError(res, error, req);
    }
  });

  // Merchant Counter Portal Dashboard (URGENT PRIORITY pinned top + stats + payouts)
  app.get("/api/merchant/portal", requireAuth, generalLimiter, async (req, res) => {
    try {
      if (!db) throw new BadRequestError("Database service is not initialized");
      const identity = await resolveTrustedCanonicalIdentity(req as any, async (uid) => {
        const profileSnap = await db!.collection("users").doc(uid).get();
        return profileSnap.exists ? (profileSnap.data() || null) : null;
      });
      const dashboard = await listMerchantPortalOrdersCommand({ db, identity });
      res.status(200).json({ success: true, ...dashboard });
    } catch (error: any) {
      console.error("Merchant Portal Dashboard Error:", error);
      sendHttpError(res, error, req);
    }
  });

  // Self-Service Local Partner Merchant Registration (enters pending_verification)
  app.post("/api/merchant/register", requireAuth, generalLimiter, async (req, res) => {
    try {
      if (!db) throw new BadRequestError("Database service is not initialized");
      const identity = await resolveTrustedCanonicalIdentity(req as any, async (uid) => {
        const profileSnap = await db!.collection("users").doc(uid).get();
        return profileSnap.exists ? (profileSnap.data() || null) : null;
      });
      const merchant = await upsertTradeMerchantCommand({
        db,
        identity,
        payload: req.body || {},
        mode: "self_register",
      });
      res.status(201).json({ success: true, merchant });
    } catch (error: any) {
      console.error("Merchant Registration Error:", error);
      sendHttpError(res, error, req);
    }
  });

  // Partner Merchant Stripe Connect Express Onboarding
  app.post("/api/merchant/connect-onboarding", requireAuth, generalLimiter, async (req, res) => {
    try {
      if (!db) throw new BadRequestError("Database service is not initialized");
      const identity = await resolveTrustedCanonicalIdentity(req as any, async (uid) => {
        const profileSnap = await db!.collection("users").doc(uid).get();
        return profileSnap.exists ? (profileSnap.data() || null) : null;
      });
      const result = await createMerchantStripeConnectLinkCommand({
        db,
        identity,
        stripeClient: process.env.STRIPE_SECRET_KEY ? getStripe() : null,
        merchantId: typeof req.body?.merchantId === "string" ? req.body.merchantId : undefined,
        originUrl: getAuthoritativeAppUrl(),
      });
      res.status(200).json(result);
    } catch (error: any) {
      console.error("Merchant Connect Onboarding Error:", error);
      sendHttpError(res, error, req);
    }
  });

  // Authenticated Merchant Counter 1-Tap Fulfillment Actions
  app.post("/api/merchant/orders/:orderId/action", requireAuth, generalLimiter, async (req, res) => {
    try {
      if (!db) throw new BadRequestError("Database service is not initialized");
      const identity = await resolveTrustedCanonicalIdentity(req as any, async (uid) => {
        const profileSnap = await db!.collection("users").doc(uid).get();
        return profileSnap.exists ? (profileSnap.data() || null) : null;
      });
      const isAdmin = identity.accountType === "admin" || (identity as any).isAdmin === true;
      const result = await executeMerchantFulfillmentActionCommand({
        db,
        actor: {
          via: "portal_auth",
          uid: identity.uid,
          isAdmin,
        },
        orderId: req.params.orderId,
        payload: req.body || {},
      });
      res.status(200).json(result);
    } catch (error: any) {
      console.error("Merchant Order Action Error:", error);
      sendHttpError(res, error, req);
    }
  });

  // Zero-Friction Magic-Link Fulfillment (HMAC-SHA256 Token Verified, Single-Order Scoped)
  app.get("/api/merchant/magic/:token", generalLimiter, async (req, res) => {
    try {
      if (!db) throw new BadRequestError("Database service is not initialized");
      const context = await getMagicLinkOrderContextCommand({
        db,
        rawToken: req.params.token,
      });
      res.status(200).json(context);
    } catch (error: any) {
      console.error("Merchant Magic Link Fetch Error:", error);
      sendHttpError(res, error, req);
    }
  });

  app.post("/api/merchant/magic/:token/action", generalLimiter, async (req, res) => {
    try {
      if (!db) throw new BadRequestError("Database service is not initialized");
      const verified = await verifyMerchantMagicLinkToken({
        db,
        rawToken: req.params.token,
      });
      const result = await executeMerchantFulfillmentActionCommand({
        db,
        actor: {
          via: "magic_link",
          uid: `magic:${verified.tokenId}`,
          merchantId: verified.merchantId,
          tokenId: verified.tokenId,
        },
        orderId: verified.orderId,
        payload: req.body || {},
      });
      res.status(200).json(result);
    } catch (error: any) {
      console.error("Merchant Magic Link Action Error:", error);
      sendHttpError(res, error, req);
    }
  });

  // Admin Partner Merchant Directory CRUD & Verification
  app.get("/api/admin/merchants", requireAdmin, generalLimiter, async (req, res) => {
    try {
      if (!db) throw new BadRequestError("Database service is not initialized");
      const identity = await resolveTrustedCanonicalIdentity(req as any, async (uid) => {
        const profileSnap = await db!.collection("users").doc(uid).get();
        return profileSnap.exists ? (profileSnap.data() || null) : null;
      });
      const merchants = await listTradeMerchantsAdminCommand({ db, identity });
      res.status(200).json({ success: true, merchants });
    } catch (error: any) {
      console.error("Admin List Merchants Error:", error);
      sendHttpError(res, error, req);
    }
  });

  app.post(
    "/api/admin/merchants",
    requireAdmin,
    requireAdminTier("financial_operator", "creating or updating partner merchants"),
    requireAdminScope({ portal: "anytrader", permissions: ["manage_supply_network"], actionLabel: "creating or updating partner merchants" }),
    generalLimiter,
    async (req, res) => {
      try {
        if (!db) throw new BadRequestError("Database service is not initialized");
        const identity = await resolveTrustedCanonicalIdentity(req as any, async (uid) => {
          const profileSnap = await db!.collection("users").doc(uid).get();
          return profileSnap.exists ? (profileSnap.data() || null) : null;
        });
        const merchant = await upsertTradeMerchantCommand({
          db,
          identity,
          payload: req.body || {},
          mode: "admin",
        });
        res.status(200).json({ success: true, merchant });
      } catch (error: any) {
        console.error("Admin Upsert Merchant Error:", error);
        sendHttpError(res, error, req);
      }
    }
  );

  app.patch(
    "/api/admin/merchants/:merchantId/status",
    requireAdmin,
    requireAdminTier("financial_operator", "updating partner merchant status"),
    requireAdminScope({ portal: "anytrader", permissions: ["manage_supply_network"], actionLabel: "updating partner merchant status" }),
    generalLimiter,
    async (req, res) => {
      try {
        if (!db) throw new BadRequestError("Database service is not initialized");
        const identity = await resolveTrustedCanonicalIdentity(req as any, async (uid) => {
          const profileSnap = await db!.collection("users").doc(uid).get();
          return profileSnap.exists ? (profileSnap.data() || null) : null;
        });
        const merchant = await setTradeMerchantStatusCommand({
          db,
          identity,
          merchantId: req.params.merchantId,
          payload: req.body || {},
        });
        res.status(200).json({ success: true, merchant });
      } catch (error: any) {
        console.error("Admin Merchant Status Error:", error);
        sendHttpError(res, error, req);
      }
    }
  );

  // Admin Supply Network Operations Feed (Line Disputes, Merchant Payouts, Live 15m RFQs)
  app.get("/api/admin/bom/operations", requireAdmin, generalLimiter, async (req, res) => {
    try {
      if (!db) throw new ServiceUnavailableError("Database service is not initialized");
      const identity = await resolveTrustedCanonicalIdentity(req as any, async (uid) => {
        const profileSnap = await db!.collection("users").doc(uid).get();
        return profileSnap.exists ? (profileSnap.data() || null) : null;
      });
      const [disputes, payouts, rfqs] = await Promise.all([
        listAdminBomLineDisputesCommand({ db, identity, limitCount: 60 }),
        listAdminMerchantPayoutsCommand({ db, identity, limitCount: 60 }),
        listAdminBomRfqsCommand({ db, identity, limitCount: 40 }),
      ]);
      const openDisputesCount = disputes.filter((d: any) => d.status === "open").length;
      const openRfqsCount = rfqs.filter((r: any) => r.status === "open").length;
      res.status(200).json({
        success: true,
        disputes,
        payouts,
        rfqs,
        summary: {
          openDisputesCount,
          openRfqsCount,
          totalPayoutsCount: payouts.length,
        },
      });
    } catch (error: any) {
      console.error("Admin BOM Operations Feed Error:", error);
      sendHttpError(res, error, req);
    }
  });

  // ============================================================================
  // Supply Network Phase 4: 1-Tap Local Auto-RFQ, Urgent Variations & Leftovers
  // ============================================================================

  // Broadcast 1-Tap Local Auto-RFQ to Top 3 Nearby Partner Merchants (15m Quote Window)
  app.post("/api/jobs/:jobId/bom/rfq", requireAuth, generalLimiter, async (req, res) => {
    try {
      if (!db) throw new BadRequestError("Database service is not initialized");
      const identity = await resolveTrustedCanonicalIdentity(req as any, async (uid) => {
        const profileSnap = await db!.collection("users").doc(uid).get();
        return profileSnap.exists ? (profileSnap.data() || null) : null;
      });
      const result = await executeBroadcastBomRfqCommand({
        db,
        identity,
        jobId: req.params.jobId,
        payload: req.body || {},
        originUrl: getAuthoritativeAppUrl(),
      });
      res.status(201).json(result);
    } catch (error: any) {
      console.error("Broadcast BOM Auto-RFQ Error:", error);
      sendHttpError(res, error, req);
    }
  });

  // List Job BOM RFQs & Live Merchant Quotes
  app.get("/api/jobs/:jobId/bom/rfqs", requireAuth, generalLimiter, async (req, res) => {
    try {
      if (!db) throw new BadRequestError("Database service is not initialized");
      const identity = await resolveTrustedCanonicalIdentity(req as any, async (uid) => {
        const profileSnap = await db!.collection("users").doc(uid).get();
        return profileSnap.exists ? (profileSnap.data() || null) : null;
      });
      const rfqs = await listJobBomRfqsCommand({
        db,
        identity,
        jobId: req.params.jobId,
      });
      res.status(200).json({ success: true, rfqs });
    } catch (error: any) {
      console.error("List Job BOM RFQs Error:", error);
      sendHttpError(res, error, req);
    }
  });

  // Authenticated Merchant Portal Live RFQ Quote Submission
  app.post("/api/bom/rfqs/:rfqId/quotes", requireAuth, generalLimiter, async (req, res) => {
    try {
      if (!db) throw new BadRequestError("Database service is not initialized");
      const identity = await resolveTrustedCanonicalIdentity(req as any, async (uid) => {
        const profileSnap = await db!.collection("users").doc(uid).get();
        return profileSnap.exists ? (profileSnap.data() || null) : null;
      });
      const isAdmin = identity.accountType === "admin" || (identity as any).isAdmin === true;
      const result = await executeSubmitBomRfqQuoteCommand({
        db,
        actor: {
          via: "portal_auth",
          uid: identity.uid,
          merchantId: typeof req.body?.merchantId === "string" ? req.body.merchantId : null,
          isAdmin,
        },
        rfqId: req.params.rfqId,
        payload: req.body || {},
      });
      res.status(200).json(result);
    } catch (error: any) {
      console.error("Submit BOM RFQ Quote Error:", error);
      sendHttpError(res, error, req);
    }
  });

  // Select Winning Live Merchant Quote -> Creates Authoritative BOM Order
  app.post("/api/bom/rfqs/:rfqId/quotes/:quoteId/select", requireAuth, generalLimiter, async (req, res) => {
    try {
      if (!db) throw new BadRequestError("Database service is not initialized");
      const identity = await resolveTrustedCanonicalIdentity(req as any, async (uid) => {
        const profileSnap = await db!.collection("users").doc(uid).get();
        return profileSnap.exists ? (profileSnap.data() || null) : null;
      });
      const result = await executeSelectBomRfqQuoteCommand({
        db,
        identity,
        rfqId: req.params.rfqId,
        quoteId: req.params.quoteId,
        payload: req.body || {},
      });
      res.status(200).json(result);
    } catch (error: any) {
      console.error("Select BOM RFQ Quote Error:", error);
      sendHttpError(res, error, req);
    }
  });

  // 1-Tap Refresh Expired RFQ Quote Price
  app.post("/api/bom/rfqs/:rfqId/quotes/:quoteId/refresh", requireAuth, generalLimiter, async (req, res) => {
    try {
      if (!db) throw new BadRequestError("Database service is not initialized");
      const identity = await resolveTrustedCanonicalIdentity(req as any, async (uid) => {
        const profileSnap = await db!.collection("users").doc(uid).get();
        return profileSnap.exists ? (profileSnap.data() || null) : null;
      });
      const result = await executeRefreshBomRfqPriceCommand({
        db,
        identity,
        rfqId: req.params.rfqId,
        quoteId: req.params.quoteId,
        originUrl: getAuthoritativeAppUrl(),
      });
      res.status(200).json(result);
    } catch (error: any) {
      console.error("Refresh BOM RFQ Quote Error:", error);
      sendHttpError(res, error, req);
    }
  });

  // Zero-Login Merchant RFQ Magic-Link Context & Quote Submission (HMAC-SHA256 Verified)
  app.get("/api/merchant/rfq-magic/:token", generalLimiter, async (req, res) => {
    try {
      if (!db) throw new BadRequestError("Database service is not initialized");
      const ctx = await getRfqMagicLinkContextCommand({
        db,
        rawToken: req.params.token,
      });
      res.status(200).json(ctx);
    } catch (error: any) {
      console.error("Merchant RFQ Magic Link GET Error:", error);
      sendHttpError(res, error, req);
    }
  });

  app.post("/api/merchant/rfq-magic/:token/quote", generalLimiter, async (req, res) => {
    try {
      if (!db) throw new BadRequestError("Database service is not initialized");
      const verified = await verifyRfqMagicLinkToken({
        db,
        rawToken: req.params.token,
      });
      const result = await executeSubmitBomRfqQuoteCommand({
        db,
        actor: {
          via: "magic_link",
          uid: `rfq_magic:${verified.tokenId}`,
          merchantId: verified.merchantId,
        },
        rfqId: verified.rfqId,
        payload: {
          ...(req.body || {}),
          merchantId: verified.merchantId,
        },
      });
      res.status(200).json(result);
    } catch (error: any) {
      console.error("Merchant RFQ Magic Link Quote Error:", error);
      sendHttpError(res, error, req);
    }
  });

  // Homeowner Pre-Authorized Mid-Job Contingency Cap Configuration
  app.post("/api/jobs/:jobId/bom/contingency-cap", requireAuth, generalLimiter, async (req, res) => {
    try {
      if (!db) throw new BadRequestError("Database service is not initialized");
      const identity = await resolveTrustedCanonicalIdentity(req as any, async (uid) => {
        const profileSnap = await db!.collection("users").doc(uid).get();
        return profileSnap.exists ? (profileSnap.data() || null) : null;
      });
      const result = await executeSetJobContingencyCapCommand({
        db,
        identity,
        jobId: req.params.jobId,
        payload: req.body || {},
      });
      res.status(200).json(result);
    } catch (error: any) {
      console.error("Set BOM Contingency Cap Error:", error);
      sendHttpError(res, error, req);
    }
  });

  // Mid-Job Urgent Variation Fast-Track Add-On BOM
  app.post("/api/jobs/:jobId/bom/urgent-variation", requireAuth, generalLimiter, async (req, res) => {
    try {
      if (!db) throw new BadRequestError("Database service is not initialized");
      const identity = await resolveTrustedCanonicalIdentity(req as any, async (uid) => {
        const profileSnap = await db!.collection("users").doc(uid).get();
        return profileSnap.exists ? (profileSnap.data() || null) : null;
      });
      const result = await executeCreateUrgentVariationBomCommand({
        db,
        identity,
        jobId: req.params.jobId,
        payload: req.body || {},
      });
      res.status(201).json(result);
    } catch (error: any) {
      console.error("Create Urgent Variation BOM Error:", error);
      sendHttpError(res, error, req);
    }
  });

  // Homeowner 1-Tap Approve/Decline Over-Cap Mid-Job Variation BOM
  app.post("/api/jobs/:jobId/bom/urgent-variation/respond", requireAuth, generalLimiter, async (req, res) => {
    try {
      if (!db) throw new BadRequestError("Database service is not initialized");
      const identity = await resolveTrustedCanonicalIdentity(req as any, async (uid) => {
        const profileSnap = await db!.collection("users").doc(uid).get();
        return profileSnap.exists ? (profileSnap.data() || null) : null;
      });
      const result = await executeRespondUrgentVariationBomCommand({
        db,
        identity,
        jobId: req.params.jobId,
        payload: req.body || {},
      });
      res.status(200).json(result);
    } catch (error: any) {
      console.error("Respond Urgent Variation BOM Error:", error);
      sendHttpError(res, error, req);
    }
  });

  // Post-Job Leftover Materials Tracking (Return for Credit vs Stored as Spare in Property Passport)
  app.post("/api/bom/orders/:orderId/leftovers", requireAuth, generalLimiter, async (req, res) => {
    try {
      if (!db) throw new BadRequestError("Database service is not initialized");
      const identity = await resolveTrustedCanonicalIdentity(req as any, async (uid) => {
        const profileSnap = await db!.collection("users").doc(uid).get();
        return profileSnap.exists ? (profileSnap.data() || null) : null;
      });
      const result = await executeRecordBomLeftoverCommand({
        db,
        identity,
        orderId: req.params.orderId,
        payload: req.body || {},
      });
      res.status(201).json(result);
    } catch (error: any) {
      console.error("Record BOM Leftover Error:", error);
      sendHttpError(res, error, req);
    }
  });

  // Server-Authoritative Recurring Service Contract Proposal (Phase B10)
  app.post("/api/recurring-schedules", requireAuth, async (req, res) => {
    try {
      if (!db) throw new BadRequestError("Database service is not initialized");
      const identity = await resolveTrustedCanonicalIdentity(req as any, async (uid) => {
        const profileSnap = await db!.collection("users").doc(uid).get();
        return profileSnap.exists ? (profileSnap.data() || null) : null;
      });
      const result = await proposeRecurringScheduleCommand({
        db,
        identity,
        input: req.body || {},
      });
      res.status(201).json(result);
    } catch (error: any) {
      console.error("Recurring Schedule Proposal Error:", error);
      sendHttpError(res, error, req);
    }
  });

  // Server-Authoritative Recurring Service Contract Lifecycle Update (Phase B10)
  app.patch("/api/recurring-schedules/:scheduleId/status", requireAuth, async (req, res) => {
    try {
      if (!db) throw new BadRequestError("Database service is not initialized");
      const identity = await resolveTrustedCanonicalIdentity(req as any, async (uid) => {
        const profileSnap = await db!.collection("users").doc(uid).get();
        return profileSnap.exists ? (profileSnap.data() || null) : null;
      });
      const result = await updateRecurringScheduleStatusCommand({
        db,
        identity,
        scheduleId: req.params.scheduleId,
        input: req.body || {},
      });
      res.status(200).json(result);
    } catch (error: any) {
      console.error("Recurring Schedule Status Update Error:", error);
      sendHttpError(res, error, req);
    }
  });

  // Server-Authoritative Recurring Job & Accepted Quote Generation (Stage 1B / Phase B10)
  app.post("/api/recurring-schedules/:scheduleId/generate-job", requireAuth, async (req, res) => {
    try {
      if (!db) throw new BadRequestError("Database service is not initialized");
      const identity = await resolveTrustedCanonicalIdentity(req as any, async (uid) => {
        const profileSnap = await db!.collection("users").doc(uid).get();
        return profileSnap.exists ? (profileSnap.data() || null) : null;
      });
      const result = await executeGenerateRecurringJobCommand({
        db,
        identity,
        scheduleId: req.params.scheduleId,
      });
      res.status(result.generated && !result.wasReplayed ? 201 : 200).json(result);
    } catch (error: any) {
      console.error("Recurring Job Generation Error:", error);
      sendHttpError(res, error, req);
    }
  });

  // Check job posting limit (authoritative quota read for both standard and monthly free emergency caps)
  app.post("/api/check-job-limit", requireAuth, async (req, res) => {
    try {
      const userId = (req as any).user.uid; // Strictly derive from authenticated token
      const { isEmergency, requestedCount = 1 } = req.body || {};
      const safeRequestedCount = Math.max(1, Number(requestedCount) || 1);
      if (!db) {
        const fallbackEmergency = computeEmergencyAllowanceState(0, 2);
        return res.json({
          allowed: true,
          count: 0,
          limit: isEmergency ? fallbackEmergency.limit : Infinity,
          isEmergency: !!isEmergency,
          emergencyAllowance: fallbackEmergency,
          warning: "Database backend disabled in sandbox",
        });
      }

      const [userDoc, platformConfig, globalTiers] = await Promise.all([
        db.collection("users").doc(userId).get(),
        getCachedConfig("global"),
        getCachedConfig("global_tiers"),
      ]);
      if (!userDoc.exists) return res.status(404).json({ error: "User not found" });

      const userData = userDoc.data() || {};
      const monthKey = getUtcMonthKey();
      const emergencyRequiresPaidUpgrade = resolveEmergencyRequiresPaidUpgrade(platformConfig);
      const directLimit = resolveDirectEmergencyMonthlyLimit(platformConfig);
      const freeEmergencyLimit = resolveFreeMonthlyEmergencyLimit(platformConfig);
      const emergencyQuotaSnap = await db
        .collection(EMERGENCY_QUOTA_COLLECTION)
        .doc(getEmergencyQuotaDocId(userId, monthKey))
        .get();
      const emergencyQuotaData = emergencyQuotaSnap.exists ? (emergencyQuotaSnap.data() || {}) : {};
      const emergencyUsed = Math.max(0, Number(emergencyQuotaData.count || 0));
      const directUsed = Math.max(0, Number(emergencyQuotaData.directCount || 0));
      const emergencyAllowance = computeEmergencyAllowanceState(emergencyUsed, freeEmergencyLimit, monthKey, {
        emergencyRequiresPaidUpgrade,
        directUsed,
        directLimit,
      });

      if (isEmergency) {
        const isDirectCheck = Boolean(req.body?.isDirect || req.body?.targetTraderId || req.body?.targetTradespersonId);
        const isAllowed = isDirectCheck
          ? emergencyAllowance.directUsed + safeRequestedCount <= emergencyAllowance.directLimit
          : !emergencyAllowance.emergencyRequiresPaidUpgrade &&
            emergencyAllowance.used + safeRequestedCount <= emergencyAllowance.limit;
        return res.json({
          allowed: isAllowed,
          count: isDirectCheck ? emergencyAllowance.directUsed : emergencyAllowance.used,
          limit: isDirectCheck ? emergencyAllowance.directLimit : emergencyAllowance.limit,
          remaining: isDirectCheck ? emergencyAllowance.directRemaining : emergencyAllowance.remaining,
          isEmergency: true,
          emergencyAllowance,
        });
      }

      const isBusiness = userData?.subscriptionType === "business";
      const hasActiveSubscription = Boolean(userData?.subscriptionId && userData?.subscriptionStatus === "active");
      const monetizationPolicy = resolveEffectiveMonetizationPolicy(platformConfig);
      const quota = resolveCreateJobQuota(userData, platformConfig, globalTiers);

      let jobCount = 0;
      let limit = quota.limit;
      let isAllowed = true;

      if (quota.enabled && !quota.isUnlimited && quota.limit > 0) {
        const quotaSnap = await db.collection("user_job_quotas").doc(`${userId}_${quota.periodKey}`).get();
        jobCount = quotaSnap.exists ? Number(quotaSnap.data()?.count || 0) : 0;
        isAllowed = jobCount + safeRequestedCount <= quota.limit;
      } else {
        limit = Infinity;
      }

      // Check for duplicate accounts based on deviceId
      let securityAlert: string | null = null;
      let suggestedStatus = "posted";

      if (userData?.deviceId && db) {
        const duplicateUsers = await db.collection("users").where("deviceId", "==", userData.deviceId).get();
        if (duplicateUsers.size > 1) {
          securityAlert = "Potential duplicate account detected (same device)";
          suggestedStatus = "pending_admin_review";

          await db.collection("security_alerts").add({
            userId,
            type: "duplicate_account",
            message: `User ${userId} shared device ID with ${duplicateUsers.size - 1} other accounts.`,
            deviceId: userData.deviceId,
            createdAt: admin.firestore.FieldValue.serverTimestamp()
          });
        }
      }

      return res.json({
        allowed: isAllowed,
        count: jobCount,
        limit: limit === null ? Infinity : limit,
        betaMode: monetizationPolicy.isPaused,
        monetizationMode: monetizationPolicy.mode,
        fairUseEnforced: monetizationPolicy.isPaused && quota.enabled && !quota.isUnlimited,
        isTrial: isBusiness && !hasActiveSubscription,
        emergencyAllowance,
        securityAlert,
        suggestedStatus,
      });
    } catch (error: any) {
      console.error("Job Limit Check Error:", error);
      return sendHttpError(res, error, req);
    }
  });

  // Check quote limit for tradespeople
  app.post("/api/check-quote-limit", requireAuth, async (req, res) => {
    try {
      const userId = (req as any).user.uid; // Strictly derive from authenticated token
      const { jobId } = req.body;
      if (!db) return res.json({ allowed: true, warning: "Database backend disabled in sandbox" });

      const userDoc = await db.collection("users").doc(userId).get();
      let userData: any = {};
      if (userDoc.exists) {
        userData = userDoc.data() || {};
      }
      const platformConfig = await getCachedConfig("global");
      const globalTiers = await getCachedConfig("global_tiers");
      
      // 1. Check Exclusive Job Constraints First
      let isJobExclusive = false;
      let exclusiveSlotsUsedToday = 0;
      let exclusiveCooldownUntilIso: string | null = null;
      let exclusiveUntilIso: string | null = null;
      if (
        jobId &&
        platformConfig?.paywallEnabled !== false &&
        platformConfig?.paidAddons?.exclusiveLeads?.enabled !== false
      ) {
        const jobDoc = await db.collection("jobs").doc(jobId).get();
        if (jobDoc.exists) {
          const jobData = jobDoc.data() || {};
          const targetedTrader =
            jobData.targetTradespersonId ||
            jobData.targetTraderId ||
            jobData.targetProId ||
            jobData.directTraderId;
          const invitedList: string[] = Array.isArray(jobData.invitedTraderIds)
            ? jobData.invitedTraderIds.filter((id: any) => typeof id === "string")
            : [];
          const isExplicitlyInvitedTrader = Boolean(
            (targetedTrader && userId === targetedTrader) || invitedList.includes(userId)
          );
          const exclusiveUntil = jobData.exclusiveUntil?.toDate ? jobData.exclusiveUntil.toDate() : (jobData.exclusiveUntil ? new Date(jobData.exclusiveUntil) : null);
          
          if (
            exclusiveUntil &&
            !Number.isNaN(exclusiveUntil.getTime()) &&
            exclusiveUntil > new Date() &&
            !isExplicitlyInvitedTrader
          ) {
            isJobExclusive = true;
            exclusiveUntilIso = exclusiveUntil.toISOString();
            
            if (!hasExclusiveLeadAccess(userData)) {
              return res.json({
                allowed: false,
                isJobExclusive: true,
                exclusiveUntil: exclusiveUntilIso,
                error: "This job is currently exclusive to active Priority Offers members. Please wait or enable Priority Offers.",
              });
            }

            // Check if UTC midnight reset is needed (aligned with quoteCommands.ts)
            const lastQuoteDate = userData.lastExclusiveQuoteDate?.toDate ? userData.lastExclusiveQuoteDate.toDate() : (userData.lastExclusiveQuoteDate ? new Date(userData.lastExclusiveQuoteDate) : new Date(0));
            const today = new Date();
            const isSameDay =
              lastQuoteDate.getUTCDate() === today.getUTCDate() &&
              lastQuoteDate.getUTCMonth() === today.getUTCMonth() &&
              lastQuoteDate.getUTCFullYear() === today.getUTCFullYear();
            
            exclusiveSlotsUsedToday = isSameDay ? (userData.exclusiveSlotsUsedToday || 0) : 0;
            if (exclusiveSlotsUsedToday >= 3) {
              return res.json({
                allowed: false,
                isJobExclusive: true,
                exclusiveUntil: exclusiveUntilIso,
                exclusiveSlotsUsedToday,
                exclusiveSlotsLimit: 3,
                error: "You have used your 3 daily exclusive quotes. You can quote on this job when it enters the public feed.",
              });
            }

            const cooldownUntil = userData.exclusiveCooldownUntil?.toDate ? userData.exclusiveCooldownUntil.toDate() : (userData.exclusiveCooldownUntil ? new Date(userData.exclusiveCooldownUntil) : new Date(0));
            if (cooldownUntil > new Date()) {
              exclusiveCooldownUntilIso = cooldownUntil.toISOString();
              return res.json({
                allowed: false,
                isJobExclusive: true,
                exclusiveUntil: exclusiveUntilIso,
                exclusiveSlotsUsedToday,
                exclusiveSlotsLimit: 3,
                exclusiveCooldownUntil: exclusiveCooldownUntilIso,
                error: "You must wait 2 hours between exclusive quotes to ensure fairness. You can quote on this job when it enters the public feed.",
              });
            }
          }
        }
      }

      // 2. Determine Tier and Limit
      const quoteMonetizationPolicy = resolveEffectiveMonetizationPolicy(platformConfig);
      if (quoteMonetizationPolicy.isPaused) {
        const fairUseQuoteLimit = quoteMonetizationPolicy.fairUseMonthlyQuoteLimit;
        if (fairUseQuoteLimit <= 0) {
          return res.json({
            allowed: true,
            count: 0,
            limit: Infinity,
            betaMode: true,
            monetizationMode: quoteMonetizationPolicy.mode,
            isJobExclusive,
            exclusiveUntil: exclusiveUntilIso,
            exclusiveSlotsUsedToday,
            exclusiveSlotsLimit: 3,
          });
        }
        const startOfMonth = new Date();
        startOfMonth.setUTCDate(1);
        startOfMonth.setUTCHours(0, 0, 0, 0);
        const monthlyQuotesSnap = await db
          .collectionGroup("quotes")
          .where("tradespersonId", "==", userId)
          .where("createdAt", ">=", admin.firestore.Timestamp.fromDate(startOfMonth))
          .get();
        const monthlyQuoteCount = monthlyQuotesSnap.size;
        return res.json({
          allowed: monthlyQuoteCount < fairUseQuoteLimit,
          count: monthlyQuoteCount,
          limit: fairUseQuoteLimit,
          betaMode: true,
          monetizationMode: quoteMonetizationPolicy.mode,
          fairUseEnforced: true,
          isJobExclusive,
          exclusiveUntil: exclusiveUntilIso,
          exclusiveSlotsUsedToday,
          exclusiveSlotsLimit: 3,
        });
      }

      const subStatus = String(userData.subscriptionStatus || "").trim().toLowerCase();
      const isTerminalInactive = ["canceled", "cancelled", "unpaid", "incomplete_expired", "free"].includes(subStatus);
      const normalizedTier = isTerminalInactive
        ? "payg"
        : normalizeTraderTier(String(userData.tier || userData.tierId || "payg"));

      let tier: { name: string; maxQuotes?: number; limitPeriod?: string } | undefined;
      let limitValue = Infinity;

      const canonicalTierConfig = globalTiers?.providerModels?.one_off_trades?.tiers?.[normalizedTier];
      if (canonicalTierConfig && typeof canonicalTierConfig.maxQuotes === "number") {
        tier = {
          name: normalizedTier,
          maxQuotes: canonicalTierConfig.maxQuotes,
          limitPeriod: "monthly",
        };
        limitValue = canonicalTierConfig.maxQuotes;
      } else if (Array.isArray(platformConfig?.feeTiers)) {
        const matched = platformConfig.feeTiers.find(
          (t: any) => normalizeTraderTier(t?.name) === normalizedTier
        );
        if (matched && typeof matched.maxQuotes === "number") {
          tier = matched;
          limitValue = matched.maxQuotes;
        }
      }

      if (!tier || !Number.isFinite(limitValue) || limitValue <= 0) {
        return res.json({
          allowed: true,
          tier: normalizedTier,
          isJobExclusive,
          exclusiveUntil: exclusiveUntilIso,
          exclusiveSlotsUsedToday,
          exclusiveSlotsLimit: 3,
        });
      }

      const isLifetime = tier.limitPeriod === "lifetime";
      const startOfMonth = new Date();
      startOfMonth.setDate(1);
      startOfMonth.setHours(0, 0, 0, 0);
      const sinceTimestamp = admin.firestore.Timestamp.fromDate(isLifetime ? new Date(0) : startOfMonth);

      let count = 0;
      try {
        const groupSnap = await db.collectionGroup("quotes")
          .where("tradespersonId", "==", userId)
          .where("createdAt", ">=", sinceTimestamp)
          .get();
        count = groupSnap.size;
      } catch {
        const legacySnap = await db.collection("quotes")
          .where("tradespersonId", "==", userId)
          .where("createdAt", ">=", sinceTimestamp)
          .get();
        count = legacySnap.size;
      }

      res.json({ allowed: count < limitValue, count, limit: limitValue, tier: normalizedTier, isJobExclusive });
    } catch (error: any) {
      console.error("Quote Limit Check Error:", error);
      return sendHttpError(res, error, req);
    }
  });

  // Postcode lookup proxy cache
  const postcodeCache = new Map<string, { data: any; expiresAt: number }>();

  // Postcode lookup proxy with rate limiting, strict alphanumeric format validation, 5s fetch timeout, and conditional caching
  app.get("/api/postcode/:postcode", postcodeLimiter, async (req, res) => {
    try {
      const rawPostcode = req.params.postcode || "";
      const formattedPostcode = rawPostcode.toUpperCase().replace(/\s/g, '');

      // Strict validation: UK postcodes are 2-8 alphanumeric characters without spaces
      if (!/^[A-Z0-9]{2,8}$/.test(formattedPostcode)) {
        return res.status(400).json({ error: "Invalid postcode format" });
      }

      const cached = postcodeCache.get(formattedPostcode);
      if (cached && Date.now() < cached.expiresAt) {
        return res.json(cached.data);
      }

      // AT-POSTCODE-01: Single AbortController timeout covering fetch + response.json() body consumption
      const { status: upstreamStatus, ok: upstreamOk, data } = await fetchPostcodeWithTimeout(
        formattedPostcode,
        fetch,
        5000
      );
      const response = { status: upstreamStatus, ok: upstreamOk };
      const isSuccess = response.ok && data && (data.status === 200 || data.result);
      const isNotFound = response.status === 404 || (data && data.status === 404);

      // Prevent memory leaks - enforce a safe 1000-entry peak limit
      if (postcodeCache.size >= 1000) {
        let deleted = false;
        const now = Date.now();
        // Remove individual expired items first
        for (const [k, v] of postcodeCache.entries()) {
          if (now >= v.expiresAt) {
            postcodeCache.delete(k);
            deleted = true;
          }
        }
        // Force-evict the first element if nothing was expired
        if (!deleted) {
          const firstKey = postcodeCache.keys().next().value;
          if (firstKey !== undefined) {
            postcodeCache.delete(firstKey);
          }
        }
      }

      // Cache successful responses for 24h, 404s for 5m, and do not cache errors/server failures
      const cacheDuration = isSuccess ? 24 * 60 * 60 * 1000 : (isNotFound ? 5 * 60 * 1000 : 0);
      if (cacheDuration > 0) {
        postcodeCache.set(formattedPostcode, {
          data,
          expiresAt: Date.now() + cacheDuration
        });
      }

      res.status(response.status).json(data);
    } catch (error: any) {
      if (error?.name === 'AbortError') {
        return res.status(504).json({ error: "Postcode lookup timed out" });
      }
      res.status(500).json({ error: "Failed to lookup postcode" });
    }
  });

  // AI Shop SSO Token Route (Server-Authoritative SSO Claims - Task 35-E Hardened)
  app.post("/api/sso-token", requireAuth, async (req, res) => {
    try {
      const caller = (req as any).user;
      const secret = process.env.JWT_SECRET;
      
      if (!secret) {
        return res.status(500).json({ error: "SSO secret not configured" });
      }

      const result = await generateAuthoritativeSsoToken(
        db,
        caller,
        secret,
        req.body,
        () => getCachedConfig("global")
      );

      res.json({ token: result.token });
    } catch (error: any) {
      sendHttpError(res, error, req);
    }
  });

  // Authoritative Provider Account-Linking Route (Task 35-E-R3 Cryptographic Trust Chain)
  app.post("/api/account/link-provider", requireAuth, async (req, res) => {
    try {
      const caller = (req as any).user;
      const { credential, idToken, providerToken, ...untrustedProviderInput } = req.body || {};
      const providerCredential = credential || idToken || providerToken;

      const result = await executeAuthoritativeAccountLinking({
        db,
        caller,
        providerCredential,
        providerInput: untrustedProviderInput,
        adminAuthInstance: admin.auth(),
      });

      res.json(result);
    } catch (error: any) {
      sendHttpError(res, error, req);
    }
  });


  // AI Shop Analytics Route
  app.post("/api/analytics/profitability", requireAuth, async (req, res) => {
    try {
      const uid = (req as any).user.uid; // Strictly derive from verified token
      if (!uid) return res.status(400).json({ error: "Missing UID" });

      if (!db) {
         return res.status(500).json({ error: "Database not initialized" });
      }

      console.log("Fetching profitability for UID:", uid);
      // Read pre-aggregated data
      const colRef = db.collection("user_profitability_daily");
      console.log("Collection reference:", colRef.path);
      const docRef = colRef.doc(uid);
      console.log("Document reference:", docRef.path);
      
      let doc;
      try {
        doc = await docRef.get();
        console.log("Document fetch successful, exists:", doc.exists);
      } catch (err: any) {
        if (err.code === 5 || err.message?.includes("NOT_FOUND")) {
            console.warn("Analytics document truly not found (expected behavior):", uid);
            doc = { exists: false };
        } else {
            console.error("Unexpected error fetching analytics:", err);
            throw err; // Re-throw if it's not a simple not_found
        }
      }
      if (doc.exists && (doc as any).data) {
        const data = (doc as any).data();
        
        // Fetch user for tier info to calculate pulse
        const userDoc = await db.collection("users").doc(uid).get();
        const userData = userDoc.data() || {};
        const tier = userData.tierId || "Basic";
        
        // Calculate dynamic pulse metrics
        const discountRate = tier === "Gold Elite" ? 0.15 : tier === "Silver Professional" ? 0.10 : 0.05;
        const projectedSavings = (data?.totalSpend || 0) * discountRate;

        res.json({
          totalRevenue: data?.totalRevenue || 0,
          totalSpend: data?.totalSpend || 0,
          netProfit: data?.netProfit || 0,
          orderCount: data?.orderCount || 0,
          quoteCount: 0,
          shopSavings: data?.shopSavings || projectedSavings,
          replenishmentAlert: (data?.totalSpend || 0) > 500,
          pulse: {
            score: Math.min(100, (data?.totalSpend || 0) / 10),
            status: (data?.totalSpend || 0) > 1000 ? "Power Buyer" : "Active Restocking",
            nextPerk: 1000 - (data?.totalSpend || 0) > 0 ? `Spend £${(1000 - (data.totalSpend || 0)).toFixed(2)} more for VIP shipping` : "VIP Shipping Unlocked!"
          }
        });
      } else {
        // Fallback for new accounts
        res.json({
          totalRevenue: 0,
          totalSpend: 0,
          netProfit: 0,
          orderCount: 0,
          quoteCount: 0,
          shopSavings: 0,
          replenishmentAlert: false,
          pulse: {
            score: 0,
            status: "New Buyer",
            nextPerk: "Spend £100 to earn your first loyalty badge"
          }
        });
      }
    } catch (error: any) {
      console.error("Analytics Error:", error);
      res.status(500).json({ error: "Failed to generate analytics" });
    }
  });

  // Smart Job Procurement Material Detection Route
  app.post("/api/job/procure-materials", requireAuth, aiLimiter, async (req, res) => {
    try {
      const { description } = req.body;
      let apiKey = process.env.GEMINI_API_KEY;
      
      if (!apiKey || apiKey === "your_gemini_api_key") {
        return res.json({ materials: [] });
      }

      const client = new GoogleGenAI({ apiKey });
      const prompt = `Analyze the following job description for a construction/trade project. 
Identify the likely material categories or specific tools a tradesperson would need to order to complete this job. 
Return a RAW JSON array of items (no markdown). 
Each object should have:
- 'item': Material category name
- 'reason': Brief explanation why it is needed for this job
- 'estimatedQuantity': A placeholder estimated quantity (integer) and unit (e.g., '10m', '50kg', '20L')
Description: ${description}`;

      const result = await client.models.generateContent({
        model: "gemini-2.5-flash",
        contents: [{ role: "user", parts: [{ text: prompt }] }],
        config: { responseMimeType: "application/json" }
      });

      let parsedResult = [];
      if (result.text && result.text !== "undefined") {
        parsedResult = JSON.parse(result.text.replace(/```json/g, "").replace(/```/g, "").trim());
      }
      res.json({ materials: parsedResult });
    } catch (error: any) {
      res.json({ materials: [] });
    }
  });

  // Direct Merchant AI "BOM" (Bill of Materials) One-Click Extraction Route
  app.post("/api/job/extract-bom", requireAuth, aiLimiter, async (req, res) => {
    try {
      const { jobTitle, category, description, quoteMessage, quoteMaterialList, propertyPassportSpecs } = req.body;
      let apiKey = process.env.GEMINI_API_KEY;

      if (!apiKey || apiKey === "your_gemini_api_key") {
        return res.json({ items: [] });
      }

      const client = new GoogleGenAI({ apiKey });
      const prompt = `You are TradeOS AI, a master UK Quantity Surveyor & Trade Merchant Estimator.
Analyze the following trade job and generate a realistic, detailed Bill of Materials (BOM) for 1-click ordering from UK merchants (Screwfix, Toolstation, Travis Perkins, City Plumbing, B&Q TradePoint, Jewson).

JOB CONTEXT:
- Title: ${jobTitle || 'Trade Job'}
- Category: ${category || 'General Building'}
- Description: ${description || 'N/A'}
- Quote Details / Scope: ${quoteMessage || 'N/A'}
- Quote Material Items: ${JSON.stringify(quoteMaterialList || [])}
- Property Specs Digital Twin: ${JSON.stringify(propertyPassportSpecs || {})}

REQUIREMENTS:
1. Extract 3 to 8 specific raw materials, consumables, and parts needed.
2. Use precise UK trade names (e.g., "15mm Copper Pipe BS EN 1057 (2m)", "Fernox TF1 Magnetic Filter", "MK 2-Gang Switched Sockets", "C16 Treated Structural Timber 47x100mm", "Mapei Ultracolor Plus Grout 5kg").
3. Provide standard realistic UK trade unit prices (£) and retail prices (£).
4. Assign to categories: "Plumbing & Heating" | "Electrical" | "Building & Timber" | "Fixings & Consumables" | "Tiling & Flooring" | "Decorating" | "Tools & PPE".
5. Suggest best supplier: "Screwfix Trade" | "Toolstation" | "Travis Perkins" | "City Plumbing" | "B&Q TradePoint" | "Jewson".
6. Check compatibility with Property Passport specs (e.g. boiler model, roof type, subfloor).

Return a JSON object with an 'items' array:
{
  "items": [
    {
      "id": "bom_1",
      "name": "Exact Part Name with spec",
      "sku": "SFX-12345",
      "category": "Plumbing & Heating",
      "quantity": 2,
      "unit": "lengths (2m)" | "units" | "packs" | "tubs (20kg)" | "rolls" | "boxes",
      "unitCost": 14.50,
      "retailCost": 19.99,
      "suggestedSupplier": "Screwfix Trade",
      "compatibilityNotes": "Fits Worcester Bosch 30i 15mm inlet pipework",
      "stockStatus": "in_stock_1hr",
      "isPassportComponent": true
    }
  ]
}`;

      // Enforce Admin Monthly AI Budget Cap and Launch Fair-Use Daily AI Cap
      const bomCaller = (req as any).user;
      await assertAiBudgetAvailable(db, {
        operationName: "extractBom",
        userId: bomCaller?.uid || null,
        isAdmin: Boolean(bomCaller?.isAdmin || bomCaller?.admin),
      });
      const activeBomModel = await geminiServer.getGlobalAiModel();

      const result = await client.models.generateContent({
        model: activeBomModel,
        contents: [{ role: "user", parts: [{ text: prompt }] }],
        config: { responseMimeType: "application/json" }
      });
      void recordAiSpendIncrement(db, "extractBom", undefined, bomCaller?.uid || null);

      let parsedResult: { items: any[] } = { items: [] };
      if (result.text && result.text !== "undefined") {
        parsedResult = JSON.parse(result.text.replace(/```json/g, "").replace(/```/g, "").trim());
      }
      if (Array.isArray(parsedResult.items) && parsedResult.items.length > 0 && db) {
        parsedResult.items = await lookupVerifiedMerchantPrices(db, parsedResult.items);
      }
      res.json(parsedResult);
    } catch (error: any) {
      if (error instanceof ServiceUnavailableError || error instanceof TooManyRequestsError) {
        return sendHttpError(res, error, req);
      }
      console.error("AI BOM Extraction error:", error);
      res.json({ items: [] });
    }
  });

  app.post("/api/driver/analytics-pulse", requireAuth, aiLimiter, async (req, res) => {
    try {
      const caller = (req as any).user;
      const isAdmin = caller?.isAdmin === true || caller?.admin === true;
      if (!isAdmin && db && caller?.uid) {
        const userSnap = await db.collection("users").doc(caller.uid).get();
        const userData = userSnap.exists ? userSnap.data() || {} : {};
        const role = String(userData.role || "").toLowerCase();
        const isDriver =
          role === "driver" ||
          role === "fleet_driver" ||
          role === "taxi_driver" ||
          userData.isDriver === true ||
          userData.accountType === "driver";
        if (!isDriver) {
          return res.status(403).json({ error: "Driver account required for analytics pulse." });
        }
      }

      const raw = req.body?.driverStats && typeof req.body.driverStats === "object" ? req.body.driverStats : {};
      const clampNum = (val: any, min: number, max: number) => {
        const n = Number(val);
        if (!Number.isFinite(n)) return 0;
        return Math.min(max, Math.max(min, Math.round(n * 100) / 100));
      };
      const sanitizedStats = {
        todayEarningsGbp: clampNum(raw.todayEarnings ?? raw.todayEarningsGbp, 0, 10000),
        weeklyEarningsGbp: clampNum(raw.weeklyEarnings ?? raw.weeklyEarningsGbp, 0, 50000),
        tripsCompleted: clampNum(raw.tripsCompleted ?? raw.ridesCompleted, 0, 5000),
        rating: clampNum(raw.rating ?? 5, 1, 5),
        acceptanceRatePct: clampNum(raw.acceptanceRate ?? 100, 0, 100),
        cancellationRatePct: clampNum(raw.cancellationRate ?? 0, 0, 100),
        onlineHours: clampNum(raw.onlineHours ?? 0, 0, 168),
      };

      const apiKey = process.env.GEMINI_API_KEY;
      if (!apiKey || apiKey === "your_gemini_api_key") {
        return res.json({ insight: "Drive near city center between 5 PM and 8 PM for peak fares." });
      }

      const client = new GoogleGenAI({ apiKey });
      const prompt = `You are an AI assistant for a taxi/ride-hailing platform (AnyRoller).
The user is a driver looking at their analytics hub.
Analyze only these numeric performance metrics: ${JSON.stringify(sanitizedStats)}
Give ONE short, highly actionable, encouraging tip (under 15 words) about when or where they should drive next to maximize earnings, or how to improve their rating/acceptance.
Limit your response to just the text of the tip. Do not use quotes.`;

      const result = await client.models.generateContent({
        model: "gemini-2.5-flash",
        contents: [{ role: "user", parts: [{ text: prompt }] }],
      });

      const insight = result.text ? result.text.trim().slice(0, 200) : "Drive near city center between 5 PM and 8 PM for peak fares.";
      res.json({ insight });
    } catch (error: any) {
      res.json({ insight: "Drive near city center between 5 PM and 8 PM for peak fares." });
    }
  });

  // Explicit allowlist of client-permitted Gemini functions (eliminates unvetted dynamic RPC execution)
  const ALLOWED_GEMINI_FUNCTIONS: Record<string, (...args: any[]) => Promise<any>> = {
    getPlatformHealthInsights: geminiServer.getPlatformHealthInsights,
    getJobEstimate: geminiServer.getJobEstimate,
    generateBroadcastDraft: geminiServer.generateBroadcastDraft,
    generateQuoteDraft: geminiServer.generateQuoteDraft,
    summarizeDisputeChat: geminiServer.summarizeDisputeChat,
    getReviewSummary: geminiServer.getReviewSummary,
    analyzeFraudRisk: geminiServer.analyzeFraudRisk,
    analyzeJobPhoto: geminiServer.analyzeJobPhoto,
    getClarifyingQuestions: geminiServer.getClarifyingQuestions,
    getMaterialList: geminiServer.getMaterialList,
    analyzeSecurityThreat: geminiServer.analyzeSecurityThreat,
    improveJobDescription: geminiServer.improveJobDescription,
    parseNaturalLanguageSearch: geminiServer.parseNaturalLanguageSearch,
    checkSafetyAndPII: geminiServer.checkSafetyAndPII,
    getDisputeResolution: geminiServer.getDisputeResolution,
    getRecommendedJobs: geminiServer.getRecommendedJobs,
    getMaintenancePredictions: geminiServer.getMaintenancePredictions,
    generateMarketingPost: geminiServer.generateMarketingPost,
    analyzeQuote: geminiServer.analyzeQuote,
    getRejectionFeedback: geminiServer.getRejectionFeedback,
    analyzeDocument: geminiServer.analyzeDocument,
    suggestNewCategories: geminiServer.suggestNewCategories,
    getMonetizationOpportunities: geminiServer.getMonetizationOpportunities,
    transcribeVoiceAudio: geminiServer.transcribeVoiceAudio,
    processVoiceAudio: geminiServer.processVoiceAudio,
    processVoiceTranscript: geminiServer.processVoiceTranscript,
    getEquipmentRecommendations: geminiServer.getEquipmentRecommendations,
    getShopRecommendations: geminiServer.getShopRecommendations,
    getBuildingRegsAndSupplierPricing: geminiServer.getBuildingRegsAndSupplierPricing,
    callTradeBot: geminiServer.callTradeBot,
    processTaxiVoiceCommand: geminiServer.processTaxiVoiceCommand,
    getAiModelRecommendations: geminiServer.getAiModelRecommendations,
    getDynamicInstantMatchPricing: geminiServer.getDynamicInstantMatchPricing,
    getNearbyTradeInsights: geminiServer.getNearbyTradeInsights,
    polishBio: geminiServer.polishBio,
    getProMatches: geminiServer.getProMatches,
    runServerPlatformMisuseDeepScan: geminiServer.runServerPlatformMisuseDeepScan,
    classifyUnmatchedSearchTermServer: geminiServer.classifyUnmatchedSearchTermServer,
    runServerAutonomousAgentTask: geminiServer.runServerAutonomousAgentTask,
  };

  const ADMIN_ONLY_GEMINI_FUNCTIONS = new Set([
    "getPlatformHealthInsights",
    "analyzeSecurityThreat",
    "getMonetizationOpportunities",
    "runServerPlatformMisuseDeepScan",
    "runServerAutonomousAgentTask",
    "suggestNewCategories"
  ]);

  // Secure Gemini API Service Call Proxy (AT-ADMIN-OPS-07: requireAuth + aiLimiter run BEFORE 10MB body parser)
  app.post("/api/gemini/call", requireAuth, aiLimiter, geminiJsonParser, async (req, res) => {
    try {
      const { functionName, args } = req.body;
      if (!functionName) {
        return res.status(400).json({ error: "Missing functionName" });
      }

      const targetFunc = ALLOWED_GEMINI_FUNCTIONS[functionName];

      if (!targetFunc || typeof targetFunc !== "function") {
        console.warn(`[Gemini RPC Blocked] Function '${functionName}' is not in the explicit allowlist.`);
        return res.status(403).json({ error: `Function '${functionName}' is not permitted or does not exist` });
      }

      if (ADMIN_ONLY_GEMINI_FUNCTIONS.has(functionName) && !(req as any).user?.isAdmin) {
        console.warn(`[Gemini RPC Blocked] Admin function '${functionName}' invoked by non-admin user '${(req as any).user?.uid}'`);
        return res.status(403).json({ error: `Function '${functionName}' requires administrator privileges` });
      }

      // Enforce Sentinel Guard per-user AI throttle for non-admin accounts
      const callerUid = (req as any).user?.uid;
      if (db && callerUid && !(req as any).user?.isAdmin) {
        try {
          const callerSnap = await db.collection("users").doc(callerUid).get();
          const throttleIso = callerSnap?.exists ? callerSnap.data()?.aiThrottledUntil : null;
          if (throttleIso && Date.parse(String(throttleIso)) > Date.now()) {
            return res.status(429).json({
              error: "AI access is temporarily throttled for your account due to security review.",
              code: "AI_ACCOUNT_THROTTLED",
              retryAfter: throttleIso,
            });
          }
        } catch {
          // Do not block legitimate AI traffic on transient user doc read errors
        }
      }

      // Enforce Trader Outreach Agent master toggle server-side
      if (
        functionName === "runServerAutonomousAgentTask" &&
        Array.isArray(args) &&
        (args[0] === "trader_outreach_pack" || args[0] === "parse_raw_leads")
      ) {
        const outreachEnabled = await isAiAgentEnabledServer(db, "traderOutreachAgentEnabled");
        if (!outreachEnabled) {
          return res.status(403).json({
            error: "Trader Outreach Agent is currently disabled in Admin Master Toggles.",
            code: "AGENT_DISABLED",
          });
        }
      }

      // Phase 6 (P6-01): Enforce Admin Monthly AI Budget Cap + Launch Fair-Use Daily AI Cap
      const geminiCaller = (req as any).user;
      await assertAiBudgetAvailable(db, {
        operationName: functionName,
        userId: geminiCaller?.uid || null,
        isAdmin: Boolean(geminiCaller?.isAdmin || geminiCaller?.admin),
      });

      if (functionName === "callTradeBot") {
        const [userMessage, history, userContext] = Array.isArray(args) ? args : [];
        const authUser = (req as any).user;
        const authoritativeRole = authUser?.isAdmin ? "admin" : (authUser?.role || "homeowner");
        const result = await geminiServer.callTradeBot(userMessage, history, userContext, { authoritativeRole });
        void recordAiSpendIncrement(db, "callTradeBot", undefined, geminiCaller?.uid || null);
        return res.json(result);
      }

      const result = await targetFunc(...(args || []));
      void recordAiSpendIncrement(db, functionName, undefined, geminiCaller?.uid || null);
      res.json(result);
    } catch (error: any) {
      if (error instanceof ServiceUnavailableError || error instanceof TooManyRequestsError) {
        return sendHttpError(res, error, req);
      }
      const upstreamStatus = geminiServer.extractUpstreamApiStatus(error);
      const cleanMessage = geminiServer.extractCleanGeminiErrorMessage(error);
      console.error(`Gemini Server Execution Error for ${req.body?.functionName}:`, cleanMessage);
      const isValidationError = typeof error?.message === "string" && error.message.startsWith("Invalid TradeBot request:");
      const responseStatus = isValidationError ? 400 : (upstreamStatus || 500);
      res.status(responseStatus).json({ error: cleanMessage || "Failed to execute Gemini function" });
    }
  });

  // High-Performance SSE Token Streaming Endpoint (<100-200ms TTFB)
  app.post("/api/gemini/stream", requireAuth, aiLimiter, async (req, res) => {
    const { task, args } = req.body || {};

    if (task !== "callTradeBotStream" && task !== "streamDiagnostic") {
      return res.status(400).json({ error: `Unknown streaming task: ${String(task || "")}` });
    }

    if (task === "streamDiagnostic" && !(req as any).user?.isAdmin) {
      return res.status(403).json({ error: "streamDiagnostic requires administrator privileges" });
    }

    if (task === "callTradeBotStream") {
      const [rawUserMessage] = Array.isArray(args) ? args : [];
      if (typeof rawUserMessage !== "string" || !rawUserMessage.trim()) {
        return res.status(400).json({ error: "Invalid TradeBot request: message cannot be empty." });
      }
      if (rawUserMessage.trim().length > 1500) {
        return res.status(400).json({ error: "Invalid TradeBot request: message exceeds 1500 characters." });
      }
    }

    const streamCaller = (req as any).user;
    try {
      await assertAiBudgetAvailable(db, {
        operationName: task,
        userId: streamCaller?.uid || null,
        isAdmin: Boolean(streamCaller?.isAdmin || streamCaller?.admin),
      });
    } catch (budgetErr: any) {
      return sendHttpError(res, budgetErr, req);
    }

    // Configure SSE Headers after validation succeeds
    res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
    res.setHeader("Cache-Control", "no-cache, no-transform");
    res.setHeader("Connection", "keep-alive");
    res.setHeader("X-Accel-Buffering", "no");
    if (res.flushHeaders) res.flushHeaders();
    void recordAiSpendIncrement(db, task, undefined, streamCaller?.uid || null);

    const abortController = new AbortController();
    const handleClientClose = () => {
      if (!res.writableEnded) {
        abortController.abort();
      }
    };
    res.on("close", handleClientClose);

    try {
      if (task === "callTradeBotStream") {
        const [userMessage, history, userContext] = Array.isArray(args) ? args : [];
        const authUser = (req as any).user;
        const authoritativeRole = authUser?.isAdmin ? "admin" : (authUser?.role || "homeowner");
        const generator = geminiServer.callTradeBotStream(userMessage, history, userContext, {
          authoritativeRole,
          abortSignal: abortController.signal
        });
        for await (const event of generator) {
          if (abortController.signal.aborted || res.writableEnded) break;
          res.write(`data: ${JSON.stringify(event)}\n\n`);
        }
      } else if (task === "streamDiagnostic") {
        const [prompt, systemInstruction] = Array.isArray(args) ? args : [];
        const generator = geminiServer.streamGeminiDiagnostic(prompt, systemInstruction);
        for await (const event of generator) {
          if (abortController.signal.aborted || res.writableEnded) break;
          res.write(`data: ${JSON.stringify(event)}\n\n`);
        }
      }
    } catch (error: any) {
      const upstreamStatus = geminiServer.extractUpstreamApiStatus(error);
      const cleanMessage = geminiServer.extractCleanGeminiErrorMessage(error);
      console.error(`Gemini Streaming Server Error [${task}]:`, cleanMessage);
      if (!abortController.signal.aborted && !res.writableEnded) {
        res.write(`data: ${JSON.stringify({ type: "error", status: upstreamStatus || 500, error: cleanMessage || "Streaming failed" })}\n\n`);
      }
    } finally {
      res.off("close", handleClientClose);
      if (!res.writableEnded) {
        res.write("data: [DONE]\n\n");
        res.end();
      }
    }
  });

  // Server-Side Semantic AI Query Cache Endpoints
  app.get("/api/gemini/cache-stats", requireAdmin, (req, res) => {
    try {
      const stats = geminiServer.getSemanticCacheTelemetry();
      res.json(stats);
    } catch (e: any) {
      return sendHttpError(res, e, req);
    }
  });

  app.post("/api/gemini/cache-clear", requireAdmin, requireAdminTier("financial_operator", "clearing Gemini semantic cache"), (req, res) => {
    try {
      geminiServer.clearSemanticCache();
      res.json({ success: true, message: "Semantic cache successfully purged" });
    } catch (e: any) {
      return sendHttpError(res, e, req);
    }
  });

  // Category Registry Synchronization Endpoint
  app.post("/api/gemini/sync-categories", requireAdmin, requireAdminTier("financial_operator", "syncing category registry"), (req, res) => {
    try {
      const { categories, synonyms } = req.body || {};
      const syncResult = geminiServer.syncCategoryRegistryServer(categories, synonyms);
      res.json(syncResult);
    } catch (e: any) {
      console.error("Failed to sync category registry to Gemini server layer:", e);
      return sendHttpError(res, e, req);
    }
  });

  // Server-Mediated Unmatched Search / Demand-Gap Telemetry Endpoint (Admin-only reads in Firestore)
  app.post("/api/telemetry/unmatched-search", requireAuth, generalLimiter, async (req, res) => {
    try {
      if (!db) {
        return res.status(503).json({ recorded: false, reason: "database_unavailable" });
      }
      const rawQuery = typeof req.body?.query === "string" ? req.body.query.trim().toLowerCase() : "";
      if (rawQuery.length < 3 || rawQuery.length > 200 || /^\d+$/.test(rawQuery)) {
        return res.status(400).json({ recorded: false, error: "Invalid telemetry query" });
      }

      const slug = rawQuery.replace(/[^a-z0-9 ]/g, "").replace(/\s+/g, "_").substring(0, 50);
      if (!slug || slug.length < 3) {
        return res.status(400).json({ recorded: false, error: "Invalid telemetry slug" });
      }

      const allowedSources = new Set(["search_bar", "ai_bot", "post_job"]);
      const allowedGapTypes = new Set(["unmatched_category", "no_traders_found"]);
      const source = allowedSources.has(req.body?.source) ? req.body.source : "search_bar";
      const gapType = allowedGapTypes.has(req.body?.gapType) ? req.body.gapType : "unmatched_category";
      const postcodeArea = typeof req.body?.postcodeArea === "string"
        ? req.body.postcodeArea.trim().toUpperCase().replace(/[^A-Z0-9 ]/g, "").split(" ")[0].slice(0, 6)
        : "";
      const suggestedCategory = typeof req.body?.category === "string"
        ? req.body.category.trim().slice(0, 80)
        : "";

      const docRef = db.collection("unmatched_search_telemetry").doc(slug);
      await db.runTransaction(async (tx) => {
        const snap = await tx.get(docRef);
        if (snap.exists) {
          tx.update(docRef, {
            searchCount: admin.firestore.FieldValue.increment(1),
            lastSearchedAt: admin.firestore.FieldValue.serverTimestamp(),
            ...(postcodeArea ? { postcodeArea } : {}),
            source,
            gapType
          });
        } else {
          tx.set(docRef, {
            id: slug,
            query: rawQuery,
            normalizedQuery: slug,
            searchCount: 1,
            lastSearchedAt: admin.firestore.FieldValue.serverTimestamp(),
            postcodeArea,
            status: "unmatched",
            source,
            gapType,
            suggestedCategory,
            userId: (req as any).user?.uid || ""
          });
        }
      });

      return res.json({ recorded: true, id: slug });
    } catch (e: any) {
      console.warn("[Telemetry] Failed to record unmatched search:", e?.message || e);
      return res.status(500).json({ recorded: false, error: "Failed to record demand telemetry" });
    }
  });

  // --- AI Agent Ecosystem Endpoints (Server-Authoritative Real Data & Live Telemetry) ---
  app.get("/api/admin/agents/settings", requireAdmin, async (_req, res) => {
    try {
      const settings = await getAiAgentSettingsServer(db);
      const activeModel = await geminiServer.getGlobalAiModel();
      res.json({ success: true, settings, activeModel });
    } catch (error: any) {
      sendHttpError(res, error);
    }
  });

  app.post("/api/admin/agents/settings", requireAdmin, requireAdminTier("financial_operator", "updating AI agent settings"), async (req, res) => {
    try {
      const actor: AdminActor = (req as any).adminActor;
      const settings = await updateAiAgentSettingsServer(db, actor, req.body || {});
      res.json({ success: true, settings });
    } catch (error: any) {
      sendHttpError(res, error);
    }
  });

  app.post("/api/admin/agents/scan", requireAdmin, async (req, res) => {
    try {
      const { agentType, payload } = req.body || {};
      const actor: AdminActor | undefined = (req as any).adminActor;
      const { data, telemetry } = await executeServerAgentScan(
        db,
        String(agentType || ""),
        payload && typeof payload === "object" ? payload : {},
        actor
      );
      res.json({ success: true, agentType, data, telemetry });
    } catch (error: any) {
      const msg = error?.message || "Failed to execute agent scan";
      if (error instanceof BadRequestError || error instanceof ServiceUnavailableError) {
        return sendHttpError(res, error);
      }
      const isUnavailable = /GEMINI_API_KEY|API_KEY|PERMISSION_DENIED|ACCESS_DENIED|unavailable/i.test(msg);
      console.error("AI Agent Scan API Error:", error);
      res.status(isUnavailable ? 503 : 500).json({
        success: false,
        status: isUnavailable ? "unavailable" : "error",
        error: msg,
      });
    }
  });

  // Closed-Loop AI Agent Action Executor (Real Broadcasts, Notifications, Concierge Attachments, Retention Offers)
  app.post("/api/admin/agents/execute-action", requireAdmin, requireAdminTier("financial_operator", "executing AI agent actions"), async (req, res) => {
    try {
      const { actionType, payload, agentName } = req.body || {};
      const actor: AdminActor = (req as any).adminActor;
      const outcome = await executeServerAgentAction(
        db,
        actor,
        String(actionType || ""),
        payload && typeof payload === "object" ? payload : {},
        String(agentName || "AI_ECOSYSTEM_AGENT"),
        process.env
      );
      res.status(outcome.success ? 200 : 200).json(outcome);
    } catch (error: any) {
      sendHttpError(res, error);
    }
  });

  // Persistent Sentinel Security Anomaly Mitigations & Resolutions
  app.get("/api/admin/sentinel/resolutions", requireAdmin, async (_req, res) => {
    try {
      if (!db) return res.json({ success: true, resolutions: [] });
      const snap = await db.collection("sentinel_anomaly_resolutions").limit(200).get();
      const resolutions = (snap.docs || []).map((d: any) => ({ id: d.id, ...d.data() }));
      res.json({ success: true, resolutions });
    } catch (error: any) {
      res.json({ success: true, resolutions: [] });
    }
  });

  app.post("/api/admin/sentinel/mitigate", requireAdmin, requireAdminTier("financial_operator", "executing Sentinel security mitigations"), async (req, res) => {
    try {
      const actor: AdminActor = (req as any).adminActor;
      const { anomalyId, actionType, targetUserId, targetDealId, note } = req.body || {};
      const result = await executeSentinelMitigationServer(db, actor, {
        anomalyId,
        actionType,
        targetUserId,
        targetDealId,
        note,
      });
      res.json(result);
    } catch (error: any) {
      sendHttpError(res, error);
    }
  });

  // Query & Add Persistent AI Agent Audit Logs
  app.get("/api/admin/agents/audit-logs", requireAdmin, async (req, res) => {
    try {
      if (!db) {
        return res.json({ logs: [] });
      }
      const snapshot = await db.collection("ai_agent_audit_logs")
        .orderBy("timestamp", "desc")
        .limit(50)
        .get();

      const logs = snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() }));
      res.json({ logs });
    } catch (error: any) {
      console.warn("Error fetching AI agent audit logs:", error);
      res.json({ logs: [] });
    }
  });

  app.post("/api/admin/agents/audit-logs", requireAdmin, requireAdminTier("financial_operator", "writing AI agent audit logs"), async (req, res) => {
    try {
      if (!db) {
        return res.status(500).json({ error: "Database not available" });
      }
      const logEntry = {
        ...req.body,
        timestamp: req.body.timestamp || new Date().toISOString()
      };
      const docRef = await db.collection("ai_agent_audit_logs").add(logEntry);
      res.json({ success: true, id: docRef.id });
    } catch (error: any) {
      console.error("Error writing audit log:", error);
      return sendHttpError(res, error, req);
    }
  });

  // Priority 2: Trader Retention Offer Redemption & Dismissal (Authenticated Trader)
  app.post("/api/trader/retention-offer/redeem", requireAuth, generalLimiter, async (req, res) => {
    try {
      const uid = (req as any).user?.uid;
      const result = await redeemTraderRetentionOfferServer(db, uid, req.body?.offerCode);
      res.json(result);
    } catch (error: any) {
      sendHttpError(res, error, req);
    }
  });

  app.post("/api/trader/retention-offer/dismiss", requireAuth, generalLimiter, async (req, res) => {
    try {
      const uid = (req as any).user?.uid;
      const result = await dismissTraderRetentionOfferServer(db, uid);
      res.json(result);
    } catch (error: any) {
      sendHttpError(res, error, req);
    }
  });

  // Priority 2: Agent ROI & Per-Agent Daily Guardrail Summary (Admin Read)
  app.get("/api/admin/agents/roi-summary", requireAdmin, async (req, res) => {
    try {
      const summary = await getAgentRoiAndGuardrailSummaryServer(db);
      res.json({ success: true, ...summary });
    } catch (error: any) {
      sendHttpError(res, error, req);
    }
  });

  // Priority 2: Admin Verified UK Merchant Price Catalog CRUD
  app.get("/api/admin/merchant-catalog", requireAdmin, async (req, res) => {
    try {
      const items = await listMerchantPriceCatalogServer(db, 200);
      res.json({ success: true, items });
    } catch (error: any) {
      sendHttpError(res, error, req);
    }
  });

  app.post(
    "/api/admin/merchant-catalog",
    requireAdmin,
    requireAdminTier("financial_operator", "updating verified UK merchant price catalog"),
    async (req, res) => {
      try {
        const actor = (req as any).adminActor || {
          uid: (req as any).user?.uid || "admin",
          email: (req as any).user?.email || null,
          tier: "super_admin",
        };
        const rows = Array.isArray(req.body?.items)
          ? req.body.items
          : req.body && typeof req.body === "object"
          ? [req.body]
          : [];
        const result = await upsertMerchantPriceCatalogServer(db, actor, rows);
        res.json({ success: true, ...result });
      } catch (error: any) {
        sendHttpError(res, error, req);
      }
    }
  );

  app.delete(
    "/api/admin/merchant-catalog/:itemId",
    requireAdmin,
    requireAdminTier("financial_operator", "deleting verified UK merchant catalog item"),
    async (req, res) => {
      try {
        const actor = (req as any).adminActor || {
          uid: (req as any).user?.uid || "admin",
          email: (req as any).user?.email || null,
          tier: "super_admin",
        };
        const result = await deleteMerchantPriceCatalogItemServer(db, actor, req.params.itemId);
        res.json(result);
      } catch (error: any) {
        sendHttpError(res, error, req);
      }
    }
  );

  // Admin Security & Misuse Email Alert Dispatcher (Real Transport + Queue Persistence)
  app.post("/api/admin/send-email-alert", requireAdmin, requireAdminTier("financial_operator", "sending admin email alerts"), async (req, res) => {
    try {
      const { to, subject, html, breachId, severity, breachType } = req.body || {};
      const recipient = to || process.env.ADMIN_ALERT_EMAIL || "";
      const result = await dispatchTransactionalEmail({
        db,
        to: recipient,
        subject: subject || "🚨 Security Alert Flagged",
        html: html || "",
        metadata: {
          breachId: breachId || null,
          severity: severity || "HIGH",
          breachType: breachType || "anomaly",
        },
      });

      if (!result.delivered) {
        const statusCode =
          result.status === "unconfigured"
            ? 503
            : result.provider === "none" && result.status === "failed"
            ? 400
            : 502;
        return res.status(statusCode).json({
          success: false,
          delivered: false,
          status: result.status,
          provider: result.provider,
          queueId: result.queueId,
          error: result.error,
          timestamp: result.timestamp,
        });
      }

      res.json({
        success: true,
        delivered: true,
        status: result.status,
        provider: result.provider,
        queueId: result.queueId,
        providerMessageId: result.providerMessageId,
        message: `Email alert delivered to ${recipient}`,
        timestamp: result.timestamp,
      });
    } catch (error: any) {
      console.error("Error in /api/admin/send-email-alert:", error);
      return res.status(500).json({ success: false, delivered: false, error: "Failed to dispatch email alert" });
    }
  });

  // Durable Staff Invitations (Expiring SHA-256 Token + Portal Scope + Regional Hub + Real Email Dispatch)
  app.post("/api/admin/invitations", requireAdmin, requireAdminTier("super_admin", "inviting admin staff"), requireAdminScope({ minTier: "super_admin", permissions: ["manage_team"], actionLabel: "inviting admin staff" }), async (req, res) => {
    try {
      const caller = (req as any).user || {};
      const result = await createAndDispatchStaffInvitation({
        db,
        email: req.body?.email,
        permissions: req.body?.permissions,
        allowedPortals: req.body?.allowedPortals,
        assignedLocation: req.body?.assignedLocation,
        role: req.body?.role,
        invitedByUid: caller.uid,
        invitedByEmail: caller.email,
        appOrigin: getAuthoritativeAppUrl(),
      });

      if (db) {
        await db.collection("admin_audit_logs").add({
          action: "send_invitation",
          targetId: result.invitationId,
          targetType: "invitation",
          details: `Staff invitation for ${result.email} (${result.status} / ${result.deliveryStatus}, portals: ${result.allowedPortals.join(",")}${result.assignedLocation ? `, hub: ${result.assignedLocation}` : ""})`,
          adminId: caller.uid,
          adminEmail: caller.email || null,
          timestamp: admin.firestore.FieldValue.serverTimestamp(),
        }).catch(() => {});
      }

      if (!result.success) {
        const httpCode = result.deliveryStatus === "unconfigured" ? 503 : 502;
        return res.status(httpCode).json(result);
      }

      res.status(201).json(result);
    } catch (err: any) {
      if (err instanceof StaffInvitationError) {
        return res.status(err.statusCode).json({ success: false, error: err.message });
      }
      sendHttpError(res, err, req);
    }
  });

  // Live Super Admin Staff Portal Scope, Granular Permissions & Regional Location Hub Editor
  app.patch(
    "/api/admin/staff/:uid/access",
    requireAdmin,
    requireAdminTier("super_admin", "updating admin staff access scope"),
    requireAdminScope({ minTier: "super_admin", permissions: ["manage_team"], actionLabel: "updating admin staff access scope" }),
    async (req, res) => {
      try {
        const caller = (req as any).user || {};
        const result = await updateStaffAdminAccessCommand({
          db,
          targetUid: String(req.params.uid || "").trim(),
          actorUid: caller.uid,
          actorEmail: caller.email,
          permissions: req.body?.permissions,
          allowedPortals: req.body?.allowedPortals,
          assignedLocation: req.body?.assignedLocation,
          role: req.body?.role,
        });
        res.json(result);
      } catch (err: any) {
        if (err instanceof StaffInvitationError) {
          return res.status(err.statusCode).json({ success: false, error: err.message });
        }
        sendHttpError(res, err, req);
      }
    }
  );

  // Permanently revoke administrative privileges for a staff member (removes admins/{uid}, clears claims, revokes tokens)
  app.delete(
    "/api/admin/staff/:uid/access",
    requireAdmin,
    requireAdminTier("super_admin", "revoking admin staff access"),
    requireAdminScope({ minTier: "super_admin", permissions: ["manage_team"], actionLabel: "revoking admin staff access" }),
    async (req, res) => {
      try {
        const caller = (req as any).user || {};
        const result = await revokeStaffAdminAccessCommand({
          db,
          targetUid: String(req.params.uid || "").trim(),
          actorUid: caller.uid,
          actorEmail: caller.email,
          reason: typeof req.body?.reason === "string" ? req.body.reason : undefined,
        });
        res.json(result);
      } catch (err: any) {
        if (err instanceof StaffInvitationError) {
          return res.status(err.statusCode).json({ success: false, error: err.message });
        }
        sendHttpError(res, err, req);
      }
    }
  );

  app.delete("/api/admin/invitations/:invitationId", requireAdmin, requireAdminTier("super_admin", "cancelling staff invitations"), async (req, res) => {
    try {
      if (!db) return res.status(503).json({ error: "Database service unavailable" });
      const invitationId = String(req.params.invitationId || "").trim();
      if (!invitationId) {
        throw new BadRequestError("invitationId is required.");
      }
      const caller = (req as any).user || {};
      const invRef = db.collection("invitations").doc(invitationId);
      const snap = await invRef.get();
      if (!snap.exists) {
        throw new NotFoundError("Invitation not found.");
      }
      const invData = snap.data() || {};
      await invRef.delete();

      await db.collection("admin_audit_logs").add({
        action: "cancel_invitation",
        targetId: invitationId,
        targetType: "invitation",
        details: `Cancelled staff invitation for ${invData.email || invitationId}`,
        adminId: caller.uid,
        adminEmail: caller.email || null,
        timestamp: admin.firestore.FieldValue.serverTimestamp(),
      }).catch(() => {});

      res.json({ success: true, invitationId });
    } catch (err: any) {
      sendHttpError(res, err, req);
    }
  });

  app.post("/api/admin/invitations/:invitationId/accept", requireAuth, async (req, res) => {
    try {
      const caller = (req as any).user || {};
      const accepted = await acceptStaffInvitationToken({
        db,
        invitationId: req.params.invitationId,
        token: req.body?.token,
        callerUid: caller.uid,
        callerEmail: caller.email,
        callerName: typeof caller.name === "string" ? caller.name : undefined,
        emailVerified: caller.email_verified === true,
      });

      if (db) {
        await db.collection("admin_audit_logs").add({
          action: "accept_invitation",
          targetId: accepted.invitationId,
          targetType: "invitation",
          details: `Staff invitation accepted by ${caller.email} (${accepted.memberId}, role: ${accepted.role}, tier: ${accepted.adminTier}, portals: ${accepted.allowedPortals.join(",")})`,
          adminId: caller.uid,
          adminEmail: caller.email || null,
          timestamp: admin.firestore.FieldValue.serverTimestamp(),
        }).catch(() => {});
      }

      res.json({ success: true, ...accepted });
    } catch (err: any) {
      if (err instanceof StaffInvitationError) {
        return res.status(err.statusCode).json({ success: false, error: err.message });
      }
      sendHttpError(res, err, req);
    }
  });

  // Server-Authoritative Notification Dispatch (H3 Hardened)
  // Prevents direct client writes to /notifications with authenticated, authorized, validated, and rate-limited dispatch
  app.post(
    "/api/notifications",
    requireAuth,
    AbuseDefenseEngine.createMiddleware("NOTIFICATION_SEND"),
    async (req, res) => {
      try {
        const callerUid = (req as any).user?.uid;
        if (!callerUid) throw new UnauthorizedError("Authentication token is missing.");
        if (!db) throw new BadRequestError("Database not initialized");

        const validated = validateNotificationPayload(req.body);
        const { recipientId, title, message, type, link, jobId, conversationId, projectId, appointmentId } = validated;

        const isAuthorized = await authorizeNotificationRequest(
          db,
          callerUid,
          (req as any).user,
          { recipientId, type, link, jobId, conversationId, projectId, rideId: (validated as any).rideId, appointmentId }
        );

        if (!isAuthorized) {
          throw new ForbiddenError("You do not have authorization to send notifications to this recipient.");
        }

        // 2. Server-controlled document creation in /notifications (Immune to client field spoofing)
        const notificationData: Record<string, any> = {
          userId: recipientId,
          senderId: callerUid,
          title,
          message,
          type,
          read: false,
          isRead: false,
          createdAt: admin.firestore.FieldValue.serverTimestamp(),
          visibleAt: admin.firestore.FieldValue.serverTimestamp(),
        };

        if (link) {
          notificationData.link = link;
          notificationData.actionPath = link;
        }
        if (jobId) {
          notificationData.jobId = jobId;
        }
        if (conversationId) {
          notificationData.conversationId = conversationId;
        }
        if (appointmentId) {
          notificationData.appointmentId = appointmentId;
        }

        const docRef = await db.collection("notifications").add(notificationData);

        // Tier 2 (Free Push) + Tier 4 (Delayed Offline WhatsApp Fallback with 5-min cooldown)
        const notifTypeLower = String(type || "").toLowerCase();
        const isCriticalEvent =
          notifTypeLower.includes("quote") ||
          notifTypeLower.includes("emergency") ||
          notifTypeLower.includes("accepted") ||
          notifTypeLower.includes("arrived");

        // Best-effort Tier 2 multi-device FCM Push (Web PWA + Native Android)
        dispatchAuthoritativeFcmPush(db, getFirebaseMessagingClient(), {
          recipientId,
          title,
          body: message,
          channelId: isCriticalEvent ? "job_leads" : "chat_messages",
          notificationId: docRef.id,
          eventType: type || "notification",
          urgent: notifTypeLower.includes("emergency") || notifTypeLower.includes("instant_match"),
          data: {
            link: link || "/notifications",
            jobId: jobId || "",
            conversationId: conversationId || "",
            type: type || "notification",
          },
        }).catch(() => {});

        // Best-effort Tier 4 delayed WhatsApp offline fallback (self-cancels if read or active within 45s)
        const waContextId =
          conversationId ||
          (validated as any).rideId ||
          jobId ||
          (link ? link.replace(/[^a-zA-Z0-9_-]/g, "_") : docRef.id);
        const waContextType: WhatsAppContextType = (validated as any).rideId
          ? "anyroller_ride"
          : notifTypeLower.includes("quote")
            ? "anytrader_quote"
            : conversationId || notifTypeLower === "message"
              ? "anytrader_chat"
              : "anytrader_job";

        enqueueWhatsAppFallback(db, {
          recipientUid: recipientId,
          senderUid: callerUid,
          senderLabel: title || "AnyTrader UK",
          contextId: waContextId,
          contextType: waContextType,
          contextSummary: message,
          deepLinkPath: link || (conversationId ? `/chat/${conversationId}` : jobId ? `/job/${jobId}` : "/notifications"),
          notificationId: docRef.id,
          urgent: isCriticalEvent,
        }).catch(() => {});

        res.json({
          success: true,
          notificationId: docRef.id,
          recipientId,
          createdAt: new Date().toISOString(),
        });
      } catch (error: any) {
        sendHttpError(res, error, req);
      }
    }
  );

  // Server-Authoritative Notification Querying / Listing (Task 35-D Hardened)
  // Requesting user is derived strictly from authentication context; client targetUserId parameter is restricted to admins
  app.get("/api/notifications", requireAuth, async (req, res) => {
    try {
      const caller = (req as any).user;
      const targetUserId = req.query.userId || req.query.uid || req.query.recipientId;
      const unreadOnly = req.query.unread === "true" || req.query.unreadOnly === "true";
      const limit = req.query.limit ? Number(req.query.limit) : 50;

      const notifications = await listAuthoritativeNotifications(db, caller, {
        targetUserId: typeof targetUserId === "string" ? targetUserId : undefined,
        unreadOnly,
        limit,
      });

      res.json({
        success: true,
        notifications,
        count: notifications.length,
      });
    } catch (error: any) {
      sendHttpError(res, error, req);
    }
  });

  // Server-Authoritative Mark-Read / Mark-Unread (Task 35-D Hardened)
  app.patch("/api/notifications/:id/read", requireAuth, async (req, res) => {
    try {
      const caller = (req as any).user;
      const notificationId = req.params.id;
      const readState = req.body?.read !== false; // defaults to true
      const result = await markAuthoritativeNotificationRead(db, caller, notificationId, readState);
      res.json(result);
    } catch (error: any) {
      sendHttpError(res, error, req);
    }
  });

  app.post("/api/notifications/:id/read", requireAuth, async (req, res) => {
    try {
      const caller = (req as any).user;
      const notificationId = req.params.id;
      const readState = req.body?.read !== false;
      const result = await markAuthoritativeNotificationRead(db, caller, notificationId, readState);
      res.json(result);
    } catch (error: any) {
      sendHttpError(res, error, req);
    }
  });

  app.patch("/api/notifications/:id", requireAuth, async (req, res) => {
    try {
      const caller = (req as any).user;
      const notificationId = req.params.id;
      const readState = req.body?.read !== undefined ? Boolean(req.body.read) : true;
      const result = await markAuthoritativeNotificationRead(db, caller, notificationId, readState);
      res.json(result);
    } catch (error: any) {
      sendHttpError(res, error, req);
    }
  });

  // Server-Authoritative Notification Deletion (Task 35-D Hardened)
  app.delete("/api/notifications/:id", requireAuth, async (req, res) => {
    try {
      const caller = (req as any).user;
      const notificationId = req.params.id;
      const result = await deleteAuthoritativeNotification(db, caller, notificationId);
      res.json(result);
    } catch (error: any) {
      sendHttpError(res, error, req);
    }
  });

  // Server-Authoritative Push Token Registration (Task 35-D + AT-CJ-NOTIF-05)
  // Strictly binds per-installation deviceId token to authenticated caller's subcollection
  app.post("/api/notifications/register-token", requireAuth, async (req, res) => {
    try {
      const caller = (req as any).user;
      const result = await registerAuthoritativePushToken(db, caller, req.body);
      res.json(result);
    } catch (error: any) {
      sendHttpError(res, error, req);
    }
  });

  app.post("/api/push-token", requireAuth, async (req, res) => {
    try {
      const caller = (req as any).user;
      const result = await registerAuthoritativePushToken(db, caller, req.body);
      res.json(result);
    } catch (error: any) {
      sendHttpError(res, error, req);
    }
  });

  // AT-CJ-NOTIF-05: Per-device push token unregistration on logout / account switch
  app.post("/api/notifications/unregister-token", requireAuth, async (req, res) => {
    try {
      const caller = (req as any).user;
      const result = await unregisterAuthoritativePushToken(db, caller, req.body || {});
      res.json(result);
    } catch (error: any) {
      sendHttpError(res, error, req);
    }
  });

  app.delete("/api/notifications/push-token/:deviceId", requireAuth, async (req, res) => {
    try {
      const caller = (req as any).user;
      const result = await unregisterAuthoritativePushToken(db, caller, {
        deviceId: req.params.deviceId,
      });
      res.json(result);
    } catch (error: any) {
      sendHttpError(res, error, req);
    }
  });

  // User Notification & WhatsApp Preferences (Server-Authoritative, Caller-Scoped)
  app.get("/api/notifications/preferences", requireAuth, async (req, res) => {
    try {
      const caller = (req as any).user;
      const prefs = await getUserNotificationPreferences(db, caller);
      res.json({ success: true, preferences: prefs });
    } catch (error: any) {
      sendHttpError(res, error, req);
    }
  });

  app.patch("/api/notifications/preferences", requireAuth, generalLimiter, async (req, res) => {
    try {
      const caller = (req as any).user;
      const prefs = await updateUserNotificationPreferences(db, caller, req.body || {});
      res.json({ success: true, preferences: prefs });
    } catch (error: any) {
      sendHttpError(res, error, req);
    }
  });

  app.post(
    "/api/notifications/whatsapp-activation-link",
    requireAuth,
    generalLimiter,
    async (req, res) => {
      try {
        const caller = (req as any).user;
        const result = await createWhatsAppActivationLink(db, caller, {
          contextLabel: typeof req.body?.contextLabel === "string" ? req.body.contextLabel : undefined,
        });
        res.json({ success: true, ...result });
      } catch (error: any) {
        sendHttpError(res, error, req);
      }
    }
  );

  app.post("/api/notifications/presence", requireAuth, async (req, res) => {
    try {
      const caller = (req as any).user;
      const result = await recordUserChatPresence(db, caller, req.body || {});
      res.json(result);
    } catch (error: any) {
      sendHttpError(res, error, req);
    }
  });

  // AT-CJ-NOTIF-06: Authoritative multi-device FCM chat push dispatch + Tier-4 WhatsApp fallback
  const handleAuthoritativeChatPush = async (req: express.Request, res: express.Response) => {
    try {
      const caller = (req as any).user;
      const body = req.body || {};
      let pushResult: any = null;
      let pushError: any = null;

      try {
        pushResult = await sendAuthoritativeChatPush(
          db,
          getFirebaseMessagingClient(),
          caller,
          body
        );
      } catch (err: any) {
        pushError = err;
      }

      // If caller is forbidden or unauthorized, fail closed immediately
      if (pushError && (pushError instanceof ForbiddenError || pushError instanceof UnauthorizedError)) {
        throw pushError;
      }

      // Enqueue Tier-4 WhatsApp fallback (45s unread delay / 5s for ride arrival) when authorized
      const recipientId = typeof body.recipientId === "string" ? body.recipientId.trim() : "";
      let whatsappFallback: any = { queued: false };
      if (recipientId && (!pushError || String(pushError?.message || "").includes("no registered push token"))) {
        const hasRide = Boolean(body.rideId);
        const contextId = body.conversationId || body.rideId || body.jobId || "chat";
        const isRideArrival = String(body.type || "").toLowerCase().includes("arrived");
        whatsappFallback = await enqueueWhatsAppFallback(db, {
          recipientUid: recipientId,
          senderUid: caller?.uid,
          senderLabel: body.title || (hasRide ? "AnyRoller Driver" : "AnyTrader Message"),
          contextId,
          contextType: hasRide ? "anyroller_ride" : "anytrader_chat",
          contextSummary: body.body || body.message || "You have a new message.",
          deepLinkPath: hasRide
            ? `/book-ride`
            : body.conversationId
              ? `/chat/${body.conversationId}`
              : body.jobId
                ? `/job/${body.jobId}`
                : "/messages",
          notificationId: body.notificationId || null,
          urgent: isRideArrival,
        }).catch(() => ({ queued: false }));
      }

      if (pushResult) {
        return res.json({ ...pushResult, whatsappFallback });
      }
      if (whatsappFallback?.queued) {
        return res.json({
          success: true,
          recipientId,
          status: "whatsapp_fallback_queued",
          whatsappFallback,
        });
      }
      throw pushError;
    } catch (error: any) {
      sendHttpError(res, error, req);
    }
  };

  app.post(
    "/api/notifications/send-chat-push",
    requireAuth,
    AbuseDefenseEngine.createMiddleware("NOTIFICATION_SEND"),
    handleAuthoritativeChatPush
  );

  // Backwards-compatible alias used by Ride/Dispatch chat push callers (same auth + rate-limit + relationship checks)
  app.post(
    "/api/chat-push",
    requireAuth,
    AbuseDefenseEngine.createMiddleware("NOTIFICATION_SEND"),
    handleAuthoritativeChatPush
  );

  // Server-Authoritative Lead Distribution & Matching Alert Dispatch (H3 Hardened)
  // Homeowner job posting leads are authoritatively matched and dispatched server-side
  app.post(
    "/api/jobs/:id/distribute-leads",
    requireAuth,
    AbuseDefenseEngine.createMiddleware("NOTIFICATION_SEND"),
    async (req, res) => {
      try {
        const callerUid = (req as any).user?.uid;
        const jobId = req.params.id;
        if (!callerUid) throw new UnauthorizedError("Authentication token is missing.");
        if (!db) throw new BadRequestError("Database not initialized");

        const jobDoc = await db.collection("jobs").doc(jobId).get();
        if (!jobDoc.exists) {
          throw new NotFoundError("Job not found.");
        }

        const jobData = jobDoc.data() || {};
        const ownerId = jobData.homeownerId || jobData.userId || jobData.ownerId || jobData.customerId;
        const isCallerAdmin = isUserAdminClaim((req as any).user);

        if (callerUid !== ownerId && !isCallerAdmin) {
          throw new ForbiddenError("Only the job creator or an administrator can distribute job notifications.");
        }

        const messagingClient = getFirebaseMessagingClient();
        const distResult = await distributeJobLeadsAuthoritative({
          db,
          jobId,
          jobData: {
            ...jobData,
            category: jobData.category || req.body?.category || "General",
            postcode: jobData.postcode || req.body?.postcode || "",
            urgency: jobData.urgency || req.body?.urgency || "standard",
          },
          callerUid,
          maxRecipients: 25,
          wave: 1,
          forceRedistribute: Boolean(req.body?.forceRedistribute && isCallerAdmin),
          dispatchFcmPush: (payload) => dispatchAuthoritativeFcmPush(db!, messagingClient, payload),
        });

        res.json({
          success: true,
          jobId,
          notifiedCount: distResult.notifiedCount,
          skippedAlreadyDistributed: distResult.skippedAlreadyDistributed,
          wave: distResult.wave,
        });
      } catch (error: any) {
        sendHttpError(res, error, req);
      }
    }
  );

  // Server-Authoritative Manual Invoice Creation (AT-CJ-INVOICE-06)
  app.post("/api/invoices/create", requireAuth, async (req, res) => {
    try {
      if (!db) throw new BadRequestError("Database service is not initialized.");
      const identity = await resolveTrustedCanonicalIdentity(req as any, async (uid) => {
        const profileSnap = await db!.collection("users").doc(uid).get();
        return profileSnap.exists ? (profileSnap.data() || null) : null;
      });
      const result = await createManualInvoiceCommand({
        db,
        identity,
        rawBody: req.body,
      });
      res.status(201).json({ success: true, id: result.id, invoice: result.invoice });
    } catch (error: any) {
      sendHttpError(res, error, req);
    }
  });

  // Server-Authoritative Official Job Invoice Creation / Retrieval (Slice 2 Money Flow Fix)
  app.post("/api/invoices/job/:jobId", requireAuth, generalLimiter, async (req, res) => {
    try {
      if (!db) throw new BadRequestError("Database service is not initialized.");
      const identity = await resolveTrustedCanonicalIdentity(req as any, async (uid) => {
        const profileSnap = await db!.collection("users").doc(uid).get();
        return profileSnap.exists ? (profileSnap.data() || null) : null;
      });
      const result = await createOrGetJobInvoiceCommand({
        db,
        identity,
        jobId: req.params.jobId,
      });
      res.status(result.created ? 201 : 200).json({ success: true, id: result.id, invoice: result.invoice });
    } catch (error: any) {
      sendHttpError(res, error, req);
    }
  });

  // Server-Authoritative Manual Invoice Status Update (Phase A4: Paid / Unpaid / Void)
  app.patch("/api/invoices/:invoiceId/status", requireAuth, generalLimiter, async (req, res) => {
    try {
      if (!db) throw new BadRequestError("Database service is not initialized.");
      const identity = await resolveTrustedCanonicalIdentity(req as any, async (uid) => {
        const profileSnap = await db!.collection("users").doc(uid).get();
        return profileSnap.exists ? (profileSnap.data() || null) : null;
      });
      const result = await updateManualInvoiceStatusCommand({
        db,
        identity,
        invoiceId: req.params.invoiceId,
        rawBody: req.body,
      });
      res.json({ success: true, id: result.id, invoice: result.invoice });
    } catch (error: any) {
      sendHttpError(res, error, req);
    }
  });

  // Server-Authoritative Manual Invoice Deletion (Phase A4: Unpaid/Void Manual Only)
  app.delete("/api/invoices/:invoiceId", requireAuth, generalLimiter, async (req, res) => {
    try {
      if (!db) throw new BadRequestError("Database service is not initialized.");
      const identity = await resolveTrustedCanonicalIdentity(req as any, async (uid) => {
        const profileSnap = await db!.collection("users").doc(uid).get();
        return profileSnap.exists ? (profileSnap.data() || null) : null;
      });
      const result = await deleteManualInvoiceCommand({
        db,
        identity,
        invoiceId: req.params.invoiceId,
      });
      res.json({ success: true, ...result });
    } catch (error: any) {
      sendHttpError(res, error, req);
    }
  });

  // Capability-Token Sanitized Public Invoice Read (Phase A4: Strategy 1 WhatsApp Share Link)
  app.get("/api/invoices/shared/:invoiceId", generalLimiter, async (req, res) => {
    try {
      if (!db) throw new BadRequestError("Database service is not initialized.");
      const token = String(req.query.token || "").trim();
      const invoice = await getSanitizedSharedInvoiceCommand({
        db,
        invoiceId: req.params.invoiceId,
        token,
      });
      res.json({ success: true, invoice });
    } catch (error: any) {
      sendHttpError(res, error, req);
    }
  });

  // Server-Authoritative Instant Match Accept / Decline Command (AT-MATCH-08 / AT-CJ-SEC-START-01)
  app.post("/api/instant-match/respond", requireAuth, async (req, res) => {
    try {
      const callerUid = (req as any).user?.uid;
      if (!callerUid) throw new UnauthorizedError("Authentication token is missing.");
      if (!db) throw new BadRequestError("Database service is not initialized.");

      const attemptId = String(req.body?.attemptId || "").trim();
      const action = req.body?.action === "decline" ? "decline" : req.body?.action === "accept" ? "accept" : null;
      if (!attemptId || !action) {
        throw new BadRequestError("attemptId and valid action ('accept' or 'decline') are required.");
      }

      const result = await respondToInstantMatchAttempt({
        db,
        uid: callerUid,
        attemptId,
        action,
      });

      // Immediately advance to Candidate #2 when a trader declines (prevents Instant Match stall!)
      if (action === "decline" && result.instantMatchId) {
        void advanceInstantMatchAfterDecline(db, result.instantMatchId).catch((advErr) => {
          console.warn("[InstantMatch] Non-blocking decline advancement warning:", advErr);
        });
      }

      res.json({ success: true, ...result });
    } catch (error: any) {
      sendHttpError(res, error, req);
    }
  });

  // Server-Authoritative Instant Match Availability & Emergency Rates Endpoint (Phase A2)
  app.post("/api/instant-match/settings", requireAuth, generalLimiter, async (req, res) => {
    try {
      const callerUid = (req as any).user?.uid;
      if (!callerUid) throw new UnauthorizedError("Authentication token is missing.");
      if (!db) throw new BadRequestError("Database service is not initialized.");

      const result = await updateInstantMatchSettingsCommand({
        db,
        authUid: callerUid,
        payload: req.body || {},
      });
      res.json(result);
    } catch (error: any) {
      sendHttpError(res, error, req);
    }
  });

  // Cloud Scheduler / Cloud Run Job Decoupled Cron Trigger Endpoints (Leased + Fenced + Honest Execution Accounting AT-ADMIN-OPS-05)
  app.post("/api/cron/:jobName", requireCronOrAdmin, async (req, res) => {
    const { jobName } = req.params;
    try {
      let outcome: { acquired: boolean; fencedOut: boolean; reason?: string; result?: any };
      let canonicalJob = jobName;

      switch (jobName) {
        case "sms-queue":
          canonicalJob = "sms_queue";
          outcome = await runWithSchedulerLease("sms_queue", 45000, async () => processSmsQueue());
          break;
        case "whatsapp-fallback-queue":
          canonicalJob = "whatsapp_fallback_queue";
          outcome = await runWithSchedulerLease("whatsapp_fallback_queue", 30000, async () =>
            processWhatsAppFallbackQueue(db)
          );
          break;
        case "daily-aggregation":
          canonicalJob = "daily_aggregation";
          outcome = await runWithSchedulerLease("daily_aggregation", 300000, async () => runDailyAggregation());
          break;
        case "driver-payouts":
          canonicalJob = "driver_payouts";
          outcome = await runWithSchedulerLease("driver_payouts", 300000, async () => runDriverPayoutOrchestration());
          break;
        case "recurring-sessions":
          canonicalJob = "recurring_sessions";
          outcome = await runWithSchedulerLease("recurring_sessions", 300000, async () => runConsultancyRecurringSessionCreator());
          break;
        case "match-scores":
          canonicalJob = "match_scores";
          outcome = await runWithSchedulerLease("match_scores", 300000, async () => runConsultancyScoreRecalculator());
          break;
        case "compliance-audit":
          canonicalJob = "compliance_audit";
          outcome = await runWithSchedulerLease("compliance_audit", 300000, async () => runComplianceGuardianAudit());
          break;
        case "sentinel-scan":
          canonicalJob = "sentinel_scan";
          outcome = await runWithSchedulerLease("sentinel_scan", 300000, async () => runSentinelAnomalyScan());
          break;
        case "matching-system":
          canonicalJob = "matching_system";
          outcome = await runWithSchedulerLease("matching_system", 12000, async (ctx) => runMatchingCycle(ctx));
          break;
        case "lead-wave-expansion":
          canonicalJob = "lead_wave_expansion";
          outcome = await runWithSchedulerLease("lead_wave_expansion", 60000, async () => {
            const pushDispatch = (payload: any) =>
              dispatchAuthoritativeFcmPush(db!, getFirebaseMessagingClient(), payload);
            const deferredPushes = await dispatchDeferredExclusiveWindowPushes({
              db,
              maxJobsPerRun: 25,
              dispatchFcmPush: pushDispatch,
            });
            const emergencyUpgrades = await notifyFifteenMinEmergencyUpgradeOffers({
              db,
              maxJobsPerRun: 25,
              dispatchFcmPush: pushDispatch,
            });
            const wave2 = await expandLowQuoteJobsWave2({
              db,
              extraRadiusMiles: 10,
              maxJobsPerRun: 25,
              dispatchFcmPush: pushDispatch,
            });
            return { deferredPushes, emergencyUpgrades, wave2 };
          });
          break;
        case "refund-reconciliation":
          canonicalJob = "refund_reconciliation";
          outcome = await runWithSchedulerLease("refund_reconciliation", 180000, async () =>
            reconcilePaymentRefundAggregates(db, getOptionalStripeClient())
          );
          break;
        case "sweep-payment-intents":
          canonicalJob = "sweep_payment_intents";
          outcome = await runWithSchedulerLease("sweep_payment_intents", 120000, async () =>
            sweepStaleCheckoutIntents({ db, stripeClient: getOptionalStripeClient() })
          );
          break;
        case "publish-cooling-off-reviews":
          canonicalJob = "cooling_off_reviews";
          outcome = await runWithSchedulerLease("cooling_off_reviews", 120000, async () =>
            publishMatureCoolingOffReviewsCommand(db)
          );
          break;
        case "site-visit-overdue-reminders":
          canonicalJob = "site_visit_overdue_reminders";
          outcome = await runWithSchedulerLease("site_visit_overdue_reminders", 120000, async () =>
            runSiteVisitOverdueRemindersCron({
              db,
              originUrl: process.env.APP_URL || process.env.PUBLIC_APP_URL || "https://anytrader.app",
            })
          );
          break;
        case "demand-surge-weather":
          canonicalJob = "demand_surge_weather";
          outcome = await runWithSchedulerLease("demand_surge_weather", 180000, async () =>
            runDemandSurgeWeatherCron()
          );
          break;
        case "trader-churn-daily":
          canonicalJob = "trader_churn_daily";
          outcome = await runWithSchedulerLease("trader_churn_daily", 180000, async () =>
            runTraderChurnDailyCron()
          );
          break;
        case "platform-diagnostics-daily":
          canonicalJob = "platform_diagnostics_daily";
          outcome = await runWithSchedulerLease("platform_diagnostics_daily", 180000, async () =>
            runPlatformDiagnosticsDailyCron()
          );
          break;
        case "bom-site-readiness":
          canonicalJob = "bom_site_readiness";
          outcome = await runWithSchedulerLease("bom_site_readiness", 120000, async () =>
            runPreStartSiteReadinessCheckCron(db)
          );
          break;
        case "bom-escrow-release":
          canonicalJob = "bom_escrow_auto_release";
          outcome = await runWithSchedulerLease("bom_escrow_auto_release", 120000, async () =>
            runBomEscrowAutoReleaseCron(db, new Date(), process.env.STRIPE_SECRET_KEY ? getStripe() : null)
          );
          break;
        case "reconcile-stale-payouts":
          canonicalJob = "reconcile_stale_payouts";
          outcome = await runWithSchedulerLease("reconcile_stale_payouts", 120000, async () =>
            reconcileStaleProviderPayoutsCommand({
              db,
              stripeClient: getOptionalStripeClient(),
            })
          );
          break;
        case "bot-auto-training":
          canonicalJob = "bot_auto_training";
          outcome = await runWithSchedulerLease("bot_auto_training", 180000, async () => {
            botAutoTrainingEngine.setFirestoreDb(db);
            return botAutoTrainingEngine.runAutoTrainingCycle("scheduled_cron", false);
          });
          break;
        case "refresh-quick-fill-pills":
          canonicalJob = "refresh_quick_fill_pills";
          outcome = await runWithSchedulerLease("refresh_quick_fill_pills", 120000, async () =>
            refreshDailyQuickFillPillsCommand(db, { triggeredBy: "cron_http" })
          );
          break;
        default:
          return res.status(404).json({ error: `Unknown cron job '${jobName}'` });
      }

      const dispatch = buildCronDispatchResponse(canonicalJob, outcome);
      return res.status(dispatch.httpStatus).json(dispatch.body);
    } catch (error: any) {
      console.error(`Error in /api/cron/${jobName}:`, error);
      res.status(500).json({
        success: false,
        executed: false,
        job: jobName,
        status: "failed",
        executedCount: 0,
        skippedCount: 0,
        failedCount: 1,
        errors: [error?.message || "Failed to execute cron job"],
        timestamp: new Date().toISOString(),
      });
    }
  });

  app.get("/api/cron/status", requireCronOrAdmin, async (req, res) => {
    try {
      const registeredJobs = [
        "sms-queue",
        "whatsapp-fallback-queue",
        "daily-aggregation",
        "driver-payouts",
        "recurring-sessions",
        "match-scores",
        "compliance-audit",
        "sentinel-scan",
        "matching-system",
        "lead-wave-expansion",
        "refund-reconciliation",
        "sweep-payment-intents",
        "publish-cooling-off-reviews",
        "site-visit-overdue-reminders",
        "bot-auto-training",
        "demand-surge-weather",
        "trader-churn-daily",
        "platform-diagnostics-daily",
        "bom-site-readiness",
        "bom-escrow-release",
        "refresh-quick-fill-pills",
        "reconcile-stale-payouts",
      ];
      if (!db) {
        return res.json({
          status: "disabled_no_db",
          locks: [],
          registeredJobs,
          inProcessCronDisabled: process.env.DISABLE_IN_PROCESS_CRON === "true",
        });
      }
      const snap = await db.collection("cron_locks").get();
      const locks = snap.docs.map(d => ({ id: d.id, ...d.data() }));
      res.json({
        success: true,
        locks,
        registeredJobs,
        inProcessCronDisabled: process.env.DISABLE_IN_PROCESS_CRON === "true",
      });
    } catch (err: any) {
      sendHttpError(res, err, req);
    }
  });

  // V6 Pre-Flight Production Readiness & Live Firestore Probe Audit Route (AT-07)
  app.get("/api/admin/production-audit", requireAdmin, async (req, res) => {
    try {
      const auditReport = await runRuntimeReadinessCheck(process.env, db);
      res.json({ success: true, ...auditReport });
    } catch (err: any) {
      sendHttpError(res, err, req);
    }
  });

  // FIN-05: Bounded Read-Only Operator Financial Reconciliation Report Endpoint (with full FIN-05 collector/evaluator audit)
  app.get("/api/admin/financial-reconciliation/report", requireAdmin, async (req, res) => {
    try {
      const caller = (req as any).user;
      const includeAudit = req.query.includeAudit !== "false";
      const report = await generateFinancialReconciliationReport(
        db,
        req.query as any,
        {
          uid: caller.uid,
          isAdmin: true,
        },
        {
          stripeClient: getOptionalStripeClient(),
          includeAudit,
        }
      );
      res.json({ success: true, ...report });
    } catch (err: any) {
      sendHttpError(res, err, req);
    }
  });

  app.post("/api/admin/financial-reconciliation/audit", requireAdmin, requireAdminTier("financial_operator", "running financial reconciliation audits"), async (req, res) => {
    try {
      const caller = (req as any).user;
      const report = await generateFinancialReconciliationReport(
        db,
        { ...(req.body || {}), includeAudit: true },
        { uid: caller.uid, isAdmin: true },
        { stripeClient: getOptionalStripeClient(), includeAudit: true }
      );
      res.json({ success: true, ...report });
    } catch (err: any) {
      sendHttpError(res, err, req);
    }
  });

  app.post("/api/admin/financial-reconciliation/resolve", requireAdmin, requireAdminTier("financial_operator", "resolving financial reconciliation findings"), async (req, res) => {
    try {
      const caller = (req as any).user;
      const result = await executeReconciliationOperatorAction({
        db,
        stripeClient: getOptionalStripeClient(),
        caller: { uid: caller.uid, email: caller.email, isAdmin: true },
        action: req.body?.action,
        jobId: req.body?.jobId,
        quoteId: req.body?.quoteId,
        milestoneId: req.body?.milestoneId,
        idempotencyKey: req.body?.idempotencyKey,
        findingCode: req.body?.findingCode,
        entityId: req.body?.entityId,
        note: req.body?.note,
      });
      res.json(result);
    } catch (err: any) {
      sendHttpError(res, err, req);
    }
  });

  // AT-ADMIN-CTRL-01, AT-ACCOUNT-01, AT-VER-09: Unified Account Suspension, Deletion & Reinstatement
  app.post("/api/admin/users/:userId/suspend", requireAdmin, requireAdminTier("financial_operator", "suspending user accounts"), requireAdminScope({ portal: "anytrader", permissions: ["manage_users"], actionLabel: "suspending user accounts" }), async (req, res) => {
    try {
      const caller = (req as any).user;
      const result = await suspendOrDeleteAccount({
        db,
        authClient: admin.auth(),
        adminUid: caller.uid,
        adminEmail: caller.email,
        targetUid: req.params.userId,
        reason: req.body?.reason || "Administrative suspension",
        mode: "suspend",
      });
      res.json(result);
    } catch (err: any) {
      sendHttpError(res, err, req);
    }
  });

  app.post("/api/admin/users/:userId/reinstate", requireAdmin, requireAdminTier("financial_operator", "reinstating user accounts"), requireAdminScope({ portal: "anytrader", permissions: ["manage_users"], actionLabel: "reinstating user accounts" }), async (req, res) => {
    try {
      const caller = (req as any).user;
      const result = await reinstateSuspendedAccount({
        db,
        authClient: admin.auth(),
        adminUid: caller.uid,
        adminEmail: caller.email,
        targetUid: req.params.userId,
        reason: req.body?.reason || "Administrative reinstatement",
      });
      res.json(result);
    } catch (err: any) {
      sendHttpError(res, err, req);
    }
  });

  const handleAdminDeleteUser = async (req: express.Request, res: express.Response) => {
    try {
      const caller = (req as any).user;
      const result = await suspendOrDeleteAccount({
        db,
        authClient: admin.auth(),
        adminUid: caller.uid,
        adminEmail: caller.email,
        targetUid: req.params.userId,
        reason: req.body?.reason || "Administrative account deletion",
        mode: "delete",
      });
      res.json(result);
    } catch (err: any) {
      sendHttpError(res, err, req);
    }
  };
  app.delete("/api/admin/users/:userId", requireAdmin, requireAdminTier("super_admin", "deleting user accounts"), requireAdminScope({ portal: "anytrader", minTier: "super_admin", actionLabel: "deleting user accounts" }), handleAdminDeleteUser);
  app.post("/api/admin/users/:userId/delete", requireAdmin, requireAdminTier("super_admin", "deleting user accounts"), requireAdminScope({ portal: "anytrader", minTier: "super_admin", actionLabel: "deleting user accounts" }), handleAdminDeleteUser);

  // Server-Authoritative User Tier, Founding Member & Recommended Categories Update (syncs users + public_profiles + audit)
  app.post("/api/admin/users/:userId/attributes", requireAdmin, requireAdminTier("financial_operator", "updating user attributes"), requireAdminScope({ portal: "anytrader", permissions: ["manage_users"], actionLabel: "updating user attributes" }), async (req, res) => {
    try {
      if (!db) return res.status(503).json({ error: "Database service unavailable" });
      const targetUid = String(req.params.userId || "").trim();
      if (!targetUid) throw new BadRequestError("targetUid is required.");
      const caller = (req as any).user || {};
      const { tierId, isFoundingMember, recommendedCategories, reason } = req.body || {};

      const nowIso = new Date().toISOString();
      const baseUserPatch: Record<string, any> = { updatedAt: nowIso };
      const basePublicPatch: Record<string, any> = { updatedAt: nowIso };
      const changes: string[] = [];

      if (tierId !== undefined) {
        const cleanTier = String(tierId || "").trim().slice(0, 64);
        if (!cleanTier) throw new BadRequestError("Valid tierId string is required.");
        baseUserPatch.tierId = cleanTier;
        baseUserPatch.tier = cleanTier;
        basePublicPatch.tierId = cleanTier;
        basePublicPatch.tier = cleanTier;
        changes.push(`tierId=${cleanTier}`);
      }
      if (typeof isFoundingMember === "boolean") {
        baseUserPatch.isFoundingMember = isFoundingMember;
        basePublicPatch.isFoundingMember = isFoundingMember;
        changes.push(`isFoundingMember=${isFoundingMember}`);
      }
      if (recommendedCategories !== undefined) {
        if (!Array.isArray(recommendedCategories)) {
          throw new BadRequestError("recommendedCategories must be an array of strings.");
        }
        const cleaned = Array.from(
          new Set(
            recommendedCategories
              .map((c: any) => String(c || "").trim())
              .filter(Boolean)
              .slice(0, 20)
          )
        );
        baseUserPatch.recommendedCategories = cleaned;
        basePublicPatch.recommendedCategories = cleaned;
        changes.push(`recommendedCategories(${cleaned.length})`);
      }

      if (changes.length === 0) {
        throw new BadRequestError("No supported attributes provided (tierId, isFoundingMember, recommendedCategories).");
      }

      const userRef = db.collection("users").doc(targetUid);
      const publicRef = db.collection("public_profiles").doc(targetUid);
      let finalUserPatch: Record<string, any> = { ...baseUserPatch };

      await db.runTransaction(async (tx: any) => {
        const [userSnap, publicSnap] = await Promise.all([tx.get(userRef), tx.get(publicRef)]);
        if (!userSnap.exists) {
          throw new NotFoundError("Target user not found.");
        }
        const existingUser = userSnap.data() || {};
        const userPatch: Record<string, any> = { ...baseUserPatch };
        const publicPatch: Record<string, any> = { ...basePublicPatch };

        if (isFoundingMember === true && existingUser.isFoundingMember !== true) {
          const foundingHandle = await readCounterInTx(tx, db, FOUNDING_TRADER_COUNTER_DOC, 1);
          const foundingOutcome = applyFoundingTraderIdFromHandle({
            tx,
            foundingHandle,
            existingUser,
            nowIso,
          });
          if (foundingOutcome.assigned && foundingOutcome.memberId) {
            Object.assign(userPatch, foundingOutcome.userPatch);
            publicPatch.memberId = foundingOutcome.memberId;
            changes.push(`memberId=${foundingOutcome.memberId}`);
          }
        } else if (isFoundingMember === false && existingUser.isFoundingMember === true) {
          const revokeOutcome = buildFoundingRevocationPatch({
            uid: targetUid,
            existingUser,
          });
          Object.assign(userPatch, revokeOutcome.userPatch);
          Object.assign(publicPatch, revokeOutcome.publicPatch);
          changes.push(`memberId=${revokeOutcome.restoredMemberId}`);
        }

        tx.set(userRef, userPatch, { merge: true });
        if (publicSnap.exists) {
          tx.set(publicRef, publicPatch, { merge: true });
        }
        finalUserPatch = userPatch;
      });

      await db.collection("admin_audit_logs").add({
        action: "update_user_attributes",
        targetId: targetUid,
        targetType: "user",
        details: `Updated user attributes (${changes.join(", ")})${reason ? ` — ${String(reason).slice(0, 200)}` : ""}`,
        adminId: caller.uid,
        adminEmail: caller.email || null,
        timestamp: admin.firestore.FieldValue.serverTimestamp(),
      }).catch(() => {});

      res.json({ success: true, userId: targetUid, updated: finalUserPatch });
    } catch (err: any) {
      sendHttpError(res, err, req);
    }
  });

  // Server-Authoritative Unified ID Lookup across Profiles (T-/B-/H-/D-/A-), AnyTrader Jobs (AT-), and AnyRoller Rides (AR-)
  app.get("/api/admin/entity-lookup", requireAdmin, async (req, res) => {
    try {
      if (!db) return res.status(503).json({ error: "Database service unavailable" });
      const q = String(req.query.q || "").trim();
      if (!q) {
        throw new BadRequestError("Query parameter 'q' is required.");
      }
      const result = await lookupAdminEntities(db, q);
      res.json(result);
    } catch (err: any) {
      sendHttpError(res, err, req);
    }
  });

  // Server-Authoritative Full Entity Relationship Tree (Profile / AnyTrader Job / AnyRoller Ride)
  app.get("/api/admin/entity-tree/:entityType/:entityId", requireAdmin, async (req, res) => {
    try {
      if (!db) return res.status(503).json({ error: "Database service unavailable" });
      const rawType = String(req.params.entityType || "").trim().toLowerCase();
      if (rawType !== "profile" && rawType !== "job" && rawType !== "ride") {
        throw new BadRequestError("entityType must be one of: profile, job, ride.");
      }
      const entityId = String(req.params.entityId || "").trim();
      if (!entityId) {
        throw new BadRequestError("entityId is required.");
      }
      const tree = await getAdminEntityTree(db, rawType, entityId);
      if (!tree) {
        throw new NotFoundError(`Entity '${entityId}' (${rawType}) was not found.`);
      }
      res.json(tree);
    } catch (err: any) {
      sendHttpError(res, err, req);
    }
  });

  // Server-Authoritative Admin Job Deletion (blocks deleting funded/assigned/disputed jobs, removes public_job_cards projection)
  app.delete("/api/admin/jobs/:jobId", requireAdmin, requireAdminTier("financial_operator", "deleting jobs"), requireAdminScope({ portal: "anytrader", permissions: ["manage_jobs"], actionLabel: "deleting jobs" }), async (req, res) => {
    try {
      if (!db) return res.status(503).json({ error: "Database service unavailable" });
      const jobId = String(req.params.jobId || "").trim();
      if (!jobId) throw new BadRequestError("jobId is required.");
      const caller = (req as any).user || {};

      const jobRef = db.collection("jobs").doc(jobId);
      const snap = await jobRef.get();
      if (!snap.exists) {
        throw new NotFoundError("Job not found.");
      }
      const data = snap.data() || {};

      const isFunded =
        data.funded === true ||
        data.isPaid === true ||
        Number(data.amountPaid || 0) > 0 ||
        Number(data.escrowBalance || 0) > 0 ||
        !["none", "unfunded", ""].includes(String(data.escrowStatus || "none").toLowerCase()) ||
        Boolean(data.escrowPaymentIntentId || data.stripePaymentIntentId);
      const isAssigned = Boolean(
        data.acceptedTradespersonId ||
        data.acceptedTraderId ||
        data.assignedTraderId ||
        data.acceptedQuoteId
      );
      const isDisputed =
        !["none", ""].includes(String(data.disputeStatus || "none").toLowerCase()) ||
        Boolean(data.disputeId || data.disputedAt);
      const isActiveLifecycle = ["in_progress", "completed", "disputed"].includes(
        String(data.status || "").toLowerCase()
      );

      if (isFunded || isAssigned || isDisputed || isActiveLifecycle) {
        throw new ConflictError(
          "Cannot delete a job that is funded, assigned to a tradesperson, in progress, completed, or under dispute."
        );
      }

      const batch = db.batch();
      batch.delete(jobRef);
      batch.delete(db.collection("public_job_cards").doc(jobId));
      await batch.commit();

      await db.collection("admin_audit_logs").add({
        action: "delete_job",
        targetId: jobId,
        targetType: "job",
        details: `Deleted unfunded/unassigned job '${data.title || jobId}' (guest=${Boolean(data.isGuest)})`,
        adminId: caller.uid,
        adminEmail: caller.email || null,
        timestamp: admin.firestore.FieldValue.serverTimestamp(),
      }).catch(() => {});

      res.json({ success: true, jobId });
    } catch (err: any) {
      sendHttpError(res, err, req);
    }
  });

  // AT-ADMIN-CONFIG-01: Atomic Versioned Pricing & Commission Config Publisher
  app.post("/api/admin/pricing-config/publish", requireAdmin, requireAdminTier("super_admin", "publishing platform pricing configuration"), async (req, res) => {
    try {
      const caller = (req as any).user;
      const result = await publishPlatformPricingConfigAtomic({
        db,
        adminUid: caller.uid,
        adminEmail: caller.email,
        tempConfig: req.body?.tempConfig,
        feeTiers: req.body?.feeTiers,
        businessTiers: req.body?.businessTiers,
        paidAddons: req.body?.paidAddons,
        commissionCapGbp:
          req.body?.commissionCapGbp !== undefined
            ? req.body.commissionCapGbp
            : req.body?.tempConfig?.commissionCapGbp,
        globalTiersProviderModels: req.body?.globalTiersProviderModels,
      });
      // Immediately clear server-side cached config, AI budget cache, & surge zones so live routes see updates without delay
      configCache.delete("global");
      configCache.delete("global_tiers");
      configCache.delete("rides");
      demandZonesCache = null;
      invalidateAiBudgetCache();
      res.json(result);
    } catch (err: any) {
      sendHttpError(res, err, req);
    }
  });

  // ==========================================
  // V8.1 STRUCTURED INTELLIGENCE DOMAIN ROUTES
  // ==========================================

  // Register task handlers for the async queue
  registerIntelligenceTaskHandlers();

  // Trigger Asynchronous Job Intelligence Analysis (AT-INTEL-JOB-01: dynamic content/version idempotency hash)
  app.post("/api/intelligence/jobs/:jobId/analyze", requireAuth, async (req, res) => {
    try {
      const { jobId } = req.params;
      const user = (req as any).user;

      if (!db) {
        return res.status(503).json({ error: "Service Unavailable: Firestore database not initialized." });
      }

      const jobDoc = await db.collection("jobs").doc(jobId).get();
      if (!jobDoc.exists) {
        return res.status(404).json({ error: `Job ${jobId} not found` });
      }
      const jobData: any = { jobId, ...jobDoc.data() };

      // Assert authorization: owner, assigned trader, or admin
      const isOwner = jobData.homeownerId === user.uid || jobData.userId === user.uid;
      const isAssignedTrader = jobData.assignedTraderId === user.uid;
      const isAdminUser = await checkIsAdmin(user);
      if (!isOwner && !isAssignedTrader && !isAdminUser) {
        return res.status(403).json({ error: "Forbidden: insufficient permissions to analyze this job" });
      }

      // V8.4 Runtime Consent Gate: enforce owner's internal_ai_use opt-out before extracting job intelligence
      const jobOwnerUid = String(jobData.homeownerId || jobData.userId || "");
      if (jobOwnerUid) {
        const internalAiPermitted = await isInternalAiUseAllowedForTenant(db, jobOwnerUid);
        if (!internalAiPermitted) {
          return res.status(403).json({
            error: "AI analysis skipped: job owner has opted out of internal AI data processing.",
            code: "INTERNAL_AI_OPTED_OUT",
          });
        }
      }

      const contentVersionHash = computeJobAnalysisVersionHash(jobData);
      const idempotencyKey = buildIdempotencyKey(jobId, "JOB_ANALYSIS_COMPLETED", contentVersionHash);
      const task = await intelligenceTaskQueue.enqueueTaskAsync(
        "job_extraction",
        "job",
        jobId,
        idempotencyKey,
        { job: jobData, contentVersionHash }
      );

      res.status(202).json({
        success: true,
        message: "Intelligence extraction task enqueued",
        taskId: task.taskId,
        idempotencyKey: task.idempotencyKey,
        contentVersionHash,
        status: task.status,
      });
    } catch (err: any) {
      sendHttpError(res, err, req);
    }
  });

  // Get Derived Job Intelligence
  app.get("/api/intelligence/jobs/:jobId", requireAuth, async (req, res) => {
    try {
      const { jobId } = req.params;
      const user = (req as any).user;

      if (db) {
        const isAdminUser = await checkIsAdmin(user);
        const jobDoc = await db.collection("jobs").doc(jobId).get();
        assertCanReadJobIntelligence({
          jobExists: jobDoc.exists,
          jobData: jobDoc.exists ? (jobDoc.data() || {}) : null,
          userUid: user?.uid,
          isAdminUser,
        });

        const intelDoc = await db.collection("intelligence_jobs").doc(jobId).get();
        if (!intelDoc.exists) {
          return res.status(404).json({ error: "Job intelligence record not found" });
        }
        return res.json({ success: true, intelligence: intelDoc.data() });
      }

      res.status(404).json({ error: "Job intelligence database not initialized" });
    } catch (err: any) {
      sendHttpError(res, err, req);
    }
  });

  // Trigger Asynchronous Property Intelligence Roll-up (Admin Only — AT-INTEL-PROP-01: strict lineage & 404 on missing property)
  app.post("/api/intelligence/properties/:propertyId/rollup", requireAdmin, async (req, res) => {
    try {
      const { propertyId } = req.params;

      if (!db) {
        return res.status(503).json({ error: "Service Unavailable: Firestore database not initialized." });
      }

      const propDoc = await db.collection("properties").doc(propertyId).get();
      if (!propDoc.exists) {
        return res.status(404).json({ error: `Target property '${propertyId}' not found.` });
      }
      const propData: any = { propertyId, ...propDoc.data() };

      // Strictly scope historical jobs to this target property's lineage ONLY
      const jobsSnap = await db
        .collection("intelligence_jobs")
        .where("propertyId", "==", propertyId)
        .get();
      const historicalJobs = jobsSnap.docs
        .map((d) => d.data())
        .filter((j: any) => j && j.propertyId === propertyId);

      const lineageVersionHash = `pv_${computeSha256(
        JSON.stringify({
          propertyId,
          updatedAt: propData.updatedAt || "",
          jobIds: historicalJobs.map((j: any) => j.jobId || "").sort(),
        })
      ).slice(0, 16)}`;

      const idempotencyKey = buildIdempotencyKey(propertyId, "PROPERTY_ROLLUP_COMPLETED", lineageVersionHash);
      const task = await intelligenceTaskQueue.enqueueTaskAsync(
        "property_rollup",
        "property",
        propertyId,
        idempotencyKey,
        { property: propData, historicalJobs }
      );

      res.status(202).json({
        success: true,
        message: "Property rollup task enqueued",
        taskId: task.taskId,
        idempotencyKey: task.idempotencyKey,
        scopedJobCount: historicalJobs.length,
        status: task.status,
      });
    } catch (err: any) {
      sendHttpError(res, err, req);
    }
  });

  // Trigger Asynchronous Property Predictive Maintenance Assessment
  app.post("/api/intelligence/properties/:propertyId/predictive-maintenance", requireAuth, async (req, res) => {
    try {
      const { propertyId } = req.params;
      const user = (req as any).user;

      // Ownership or Admin access check
      if (db) {
        const propDoc = await db.collection("properties").doc(propertyId).get();
        if (!propDoc.exists) {
          return res.status(404).json({ error: "Property not found" });
        }
        const propData = propDoc.data();
        const isOwner = propData?.ownerId === user.uid || propData?.homeownerId === user.uid;
        const isAdmin = await checkIsAdmin(user);
        if (!isOwner && !isAdmin) {
          return res.status(403).json({ error: "Forbidden: Not property owner or admin" });
        }
      }

      const {
        componentType,
        predictionType,
        forecastStart,
        forecastEnd,
        likelihood,
        severity,
        rationale,
        evidenceIds,
        rawCandidate,
      } = req.body || {};

      const idempotencyKey = buildIdempotencyKey(
        propertyId,
        `PM_${componentType || "roof"}_${forecastStart || "default"}`,
        "v1"
      );
      const task = await intelligenceTaskQueue.enqueueTaskAsync(
        "predictive_maintenance",
        "property",
        propertyId,
        idempotencyKey,
        {
          propertyId,
          componentType,
          predictionType,
          forecastStart,
          forecastEnd,
          likelihood,
          severity,
          rationale,
          evidenceIds,
          rawCandidate,
          provenance: {
            source: user.uid,
            origin: "api_request",
            triggeredBy: user.uid,
          },
          isVerifiedServerAction: false,
        }
      );

      res.status(202).json({
        success: true,
        message: "Property predictive maintenance task enqueued",
        taskId: task.taskId,
        idempotencyKey: task.idempotencyKey,
        status: task.status,
      });
    } catch (err: any) {
      sendHttpError(res, err, req);
    }
  });

  // Admin Quality Review & Human Correction (AT-INTEL-QUALITY-01: fail-closed atomic commit of review + audit event)
  app.post("/api/intelligence/quality/review", requireAdmin, async (req, res) => {
    try {
      if (!db) {
        return res.status(503).json({
          error: "Service Unavailable: Firestore database required to atomically persist quality review and audit log.",
        });
      }

      const user = (req as any).user;
      const { targetCollection, targetId, targetVersionId, action, reason, originalCandidate, correctedResult } = req.body || {};

      // Atomically persists BOTH intelligence_quality review doc and immutable intelligence_events audit log
      const reviewOutcome = await qualityReviewService.applyAndPersistReview(
        {
          targetCollection,
          targetId,
          targetVersionId,
          action,
          reviewerId: user.uid || "admin",
          reason,
          originalCandidate,
          correctedResult,
        },
        db
      );

      res.json({
        success: true,
        persistedAtomically: true,
        review: reviewOutcome.review,
        auditEventId: reviewOutcome.auditEvent.eventId,
      });
    } catch (err: any) {
      sendHttpError(res, err, req);
    }
  });

  // Controlled Historical Backfill (Admin Only, Strict Boolean dryRun + Closed Collection Allowlist)
  app.post("/api/intelligence/backfill", requireAdmin, async (req, res) => {
    try {
      const validated = parseAdminBackfillOptions(req.body || {});

      if (!db) {
        return res.status(503).json({
          error: "Service Unavailable: Firestore database instance required for production backfill execution",
        });
      }

      const progress = await controlledBackfillEngine.executeFirestoreBackfill(db, validated);

      res.json({
        success: true,
        mode: validated.dryRun ? "DRY_RUN" : "LIVE_BACKFILL",
        progress,
      });
    } catch (err: any) {
      if (err instanceof BackfillValidationError) {
        return res.status(400).json({ success: false, error: err.message });
      }
      sendHttpError(res, err, req);
    }
  });

  // ==========================================
  // V8.3 TASK 29 — CONTRACTOR ARCHIVE RIGHTS BOUNDARY
  // Server-Authoritative Boundary & Purpose Eligibility
  // ==========================================

  // Register Contractor Archive Rights Boundary
  app.post("/api/intelligence/contractor-archives/register", requireAuth, async (req, res) => {
    try {
      const user = (req as any).user;
      const {
        archiveReference,
        title,
        description,
        allowInternalAi,
        purposes,
        restrictions,
        components,
        linkProvenance,
      } = req.body || {};

      if (!archiveReference || typeof archiveReference !== "string") {
        return res.status(400).json({ error: "Missing or invalid archiveReference" });
      }

      // Enforce strict tenant binding (tenantId === authenticated user UID)
      const tenantId = user.uid;
      const contractorUid = user.uid;

      if (db) {
        contractorArchiveRightsService.setFirestoreDb(db);
      }

      const outcome = await contractorArchiveRightsService.registerArchiveRights({
        tenantId,
        contractorUid,
        archiveReference,
        title,
        description,
        allowInternalAi,
        purposes,
        restrictions,
        components,
        linkProvenance,
        recordedBy: user.uid,
      });

      res.status(201).json({
        success: true,
        archiveId: outcome.archiveId,
        rightsId: outcome.rightsRecord.rightsId,
        rightsRecord: outcome.rightsRecord,
        provenanceNodeId: outcome.provenanceNode?.nodeId,
        componentCount: outcome.componentRights?.length || 0,
      });
    } catch (err: any) {
      if (err instanceof ContractorArchiveSecurityError) {
        return res.status(403).json({ error: err.message });
      }
      if (err instanceof ContractorArchiveValidationError) {
        return res.status(400).json({ error: err.message });
      }
      sendHttpError(res, err, req);
    }
  });

  // Evaluate Contractor Archive Eligibility
  app.post("/api/intelligence/contractor-archives/:archiveId/evaluate", requireAuth, async (req, res) => {
    try {
      const user = (req as any).user;
      const { archiveId } = req.params;
      const { purpose, componentId, originType } = req.body || {};

      if (!purpose || typeof purpose !== "string") {
        return res.status(400).json({ error: "Missing required 'purpose' field" });
      }

      if (db) {
        contractorArchiveRightsService.setFirestoreDb(db);
      }

      const tenantId = user.uid;
      const isAdmin = await checkIsAdmin(user);

      let result;
      if (componentId) {
        result = await contractorArchiveRightsService.evaluateComponentEligibility({
          tenantId,
          archiveId,
          componentId,
          purpose: purpose as any,
          originType,
          requestedByUid: user.uid,
          isAdmin,
        });
      } else {
        result = await contractorArchiveRightsService.evaluateArchiveEligibility({
          tenantId,
          archiveId,
          purpose: purpose as any,
          requestedByUid: user.uid,
          isAdmin,
        });
      }

      res.json({
        success: true,
        result,
      });
    } catch (err: any) {
      if (err instanceof ContractorArchiveSecurityError) {
        return res.status(403).json({ error: err.message });
      }
      sendHttpError(res, err, req);
    }
  });

  // Revoke Contractor Archive Rights
  app.post("/api/intelligence/contractor-archives/:archiveId/revoke", requireAuth, async (req, res) => {
    try {
      const user = (req as any).user;
      const { archiveId } = req.params;
      const { reason } = req.body || {};

      if (!reason || typeof reason !== "string") {
        return res.status(400).json({ error: "Missing required 'reason' field" });
      }

      if (db) {
        contractorArchiveRightsService.setFirestoreDb(db);
      }

      const tenantId = user.uid;
      const outcome = await contractorArchiveRightsService.revokeArchiveRights(
        tenantId,
        archiveId,
        reason,
        user.uid
      );

      res.json({
        success: true,
        archiveId,
        status: outcome.status,
        revocationReason: outcome.revocationReason,
      });
    } catch (err: any) {
      if (err instanceof ContractorArchiveSecurityError) {
        return res.status(403).json({ error: err.message });
      }
      sendHttpError(res, err, req);
    }
  });

  // Register Data Classification
  app.post("/api/intelligence/data-classification/register", requireAuth, async (req, res) => {
    try {
      const user = (req as any).user;
      const {
        classificationId,
        recordType,
        recordId,
        category,
        sensitivity,
        restrictions,
        provenanceRef,
        rightsRef,
        archiveRef,
      } = req.body || {};

      if (!recordType || !recordId || !category || !provenanceRef) {
        return res.status(400).json({ error: "Missing required fields: recordType, recordId, category, provenanceRef" });
      }

      const tenantId = user.uid;
      const record = await dataClassificationEligibilityService.registerClassification({
        classificationId,
        recordType,
        recordId,
        category,
        sensitivity,
        restrictions,
        provenanceRef,
        rightsRef,
        archiveRef,
        tenantId,
        recordedBy: user.uid,
      });

      res.json({
        success: true,
        record,
      });
    } catch (err: any) {
      if (err instanceof DataClassificationSecurityError) {
        return res.status(403).json({ error: err.message });
      }
      if (err instanceof DataClassificationValidationError) {
        return res.status(400).json({ error: err.message });
      }
      sendHttpError(res, err, req);
    }
  });

  // Evaluate Data Eligibility
  app.post("/api/intelligence/data-classification/evaluate", requireAuth, async (req, res) => {
    try {
      const user = (req as any).user;
      const { recordType, recordId, requestedPurpose, classificationId } = req.body || {};

      if (!recordType || !recordId || !requestedPurpose) {
        return res.status(400).json({ error: "Missing required fields: recordType, recordId, requestedPurpose" });
      }

      const tenantId = user.uid;
      // AT-INTEL-CLASS-01: Public HTTP routes must NEVER honor caller-supplied isInternalAi flags
      const decision = await dataClassificationEligibilityService.evaluateEligibility({
        tenantId,
        recordType,
        recordId,
        requestedPurpose,
        classificationId,
        context: {
          callerUid: user.uid,
          isInternalAi: false,
          executionChannel: "public_api",
        },
      });

      res.json({
        success: true,
        decision,
      });
    } catch (err: any) {
      if (err instanceof DataClassificationSecurityError) {
        return res.status(403).json({ error: err.message });
      }
      sendHttpError(res, err, req);
    }
  });

  // Revoke Data Classification
  app.post("/api/intelligence/data-classification/revoke", requireAuth, async (req, res) => {
    try {
      const user = (req as any).user;
      const { classificationId, reason } = req.body || {};

      if (!classificationId || !reason) {
        return res.status(400).json({ error: "Missing required fields: classificationId, reason" });
      }

      const tenantId = user.uid;
      const record = await dataClassificationEligibilityService.revokeClassification(
        tenantId,
        classificationId,
        reason
      );

      res.json({
        success: true,
        classificationId: record.classificationId,
        status: record.status,
        revocationReason: record.revocationReason,
      });
    } catch (err: any) {
      if (err instanceof DataClassificationSecurityError) {
        return res.status(403).json({ error: err.message });
      }
      if (err instanceof DataClassificationValidationError) {
        return res.status(400).json({ error: err.message });
      }
      sendHttpError(res, err, req);
    }
  });

  // =========================================================================
  // Task 31: AI Training & Usage Controls Endpoints
  // =========================================================================

  // Register / Configure AI Usage Controls
  app.post("/api/intelligence/ai-controls/register", requireAuth, async (req, res) => {
    try {
      const user = (req as any).user;
      const {
        controlId,
        recordType,
        recordId,
        scope,
        purposes,
        trainingConsent,
        modelTiersAllowed,
        restrictions,
        provenanceRef,
        rightsRef,
        classificationRef,
        archiveRef,
        reConsentCeremony,
      } = req.body || {};

      if (!recordType || !recordId || !provenanceRef) {
        return res.status(400).json({ error: "Missing required fields: recordType, recordId, provenanceRef" });
      }

      if (db) {
        aiTrainingUsageControlsService.setFirestoreDb(db);
      }

      const tenantId = user.uid;
      const record = await aiTrainingUsageControlsService.registerAiUsageControls({
        controlId,
        recordType,
        recordId,
        scope,
        purposes,
        trainingConsent,
        modelTiersAllowed,
        restrictions,
        provenanceRef,
        rightsRef,
        classificationRef,
        archiveRef,
        reConsentCeremony,
        tenantId,
        recordedBy: user.uid,
      });

      res.json({
        success: true,
        record,
      });
    } catch (err: any) {
      if (err instanceof AiUsageControlsSecurityError) {
        return res.status(403).json({ error: err.message });
      }
      if (err instanceof AiUsageControlsValidationError) {
        return res.status(400).json({ error: err.message });
      }
      sendHttpError(res, err, req);
    }
  });

  // Evaluate AI Usage & Training Eligibility
  app.post("/api/intelligence/ai-controls/evaluate", requireAuth, async (req, res) => {
    try {
      const user = (req as any).user;
      const { recordType, recordId, requestedPurpose, controlId, targetModelTier } = req.body || {};

      if (!recordType || !recordId || !requestedPurpose) {
        return res.status(400).json({ error: "Missing required fields: recordType, recordId, requestedPurpose" });
      }

      if (db) {
        aiTrainingUsageControlsService.setFirestoreDb(db);
      }

      const tenantId = user.uid;
      // AT-INTEL-CLASS-01: Public HTTP routes must NEVER honor caller-supplied isInternalAi flags
      const decision = await aiTrainingUsageControlsService.evaluateAiUsageEligibility({
        tenantId,
        recordType,
        recordId,
        requestedPurpose,
        controlId,
        targetModelTier,
        context: {
          callerUid: user.uid,
          isInternalAi: false,
          executionChannel: "public_api",
        },
      });

      res.json({
        success: true,
        decision,
      });
    } catch (err: any) {
      if (err instanceof AiUsageControlsSecurityError) {
        return res.status(403).json({ error: err.message });
      }
      if (err instanceof AiUsageControlsValidationError) {
        return res.status(400).json({ error: err.message });
      }
      sendHttpError(res, err, req);
    }
  });

  // Get AI Usage Control Record
  app.get("/api/intelligence/ai-controls/:controlId", requireAuth, async (req, res) => {
    try {
      const user = (req as any).user;
      const { controlId } = req.params;

      if (db) {
        aiTrainingUsageControlsService.setFirestoreDb(db);
      }

      const record = await aiTrainingUsageControlsService.getAiUsageControlRecord(controlId, user.uid);
      if (!record) {
        return res.status(404).json({ error: "AI usage control record not found" });
      }

      res.json({
        success: true,
        record,
      });
    } catch (err: any) {
      if (err instanceof AiUsageControlsSecurityError) {
        return res.status(403).json({ error: err.message });
      }
      sendHttpError(res, err, req);
    }
  });

  // Revoke AI Usage Controls
  app.post("/api/intelligence/ai-controls/:controlId/revoke", requireAuth, async (req, res) => {
    try {
      const user = (req as any).user;
      const { controlId } = req.params;
      const { reason } = req.body || {};

      if (!reason || typeof reason !== "string") {
        return res.status(400).json({ error: "Missing required 'reason' field" });
      }

      if (db) {
        aiTrainingUsageControlsService.setFirestoreDb(db);
      }

      const tenantId = user.uid;
      const record = await aiTrainingUsageControlsService.revokeAiUsageControls(
        tenantId,
        controlId,
        reason,
        user.uid
      );

      res.json({
        success: true,
        controlId: record.controlId,
        status: record.status,
        revocationReason: record.revocationReason,
      });
    } catch (err: any) {
      if (err instanceof AiUsageControlsSecurityError) {
        return res.status(403).json({ error: err.message });
      }
      if (err instanceof AiUsageControlsValidationError) {
        return res.status(400).json({ error: err.message });
      }
      sendHttpError(res, err, req);
    }
  });

  // =========================================================================
  // V8.3 Task 32: Revocation, Retention & Deletion API Routes
  // =========================================================================

  // Register or update retention policy
  app.post("/api/intelligence/data-lifecycle/policy/register", requireAuth, async (req, res) => {
    try {
      const user = (req as any).user;
      const { recordType, retentionClass, retentionPeriodDays, retentionUntil, legalHold, legalHoldReason } = req.body || {};

      // Security Remediation B: Legal Hold is strictly privileged. Ordinary users cannot create, modify, or remove legal holds.
      const isAdmin = await checkIsAdmin(user);
      if ((legalHold !== undefined || legalHoldReason !== undefined) && !isAdmin) {
        return res.status(403).json({ error: "Forbidden: Only administrators can create, modify, or remove legal holds" });
      }

      if (db) {
        dataRetentionService.setFirestoreDb(db);
      }

      const policy = await dataRetentionService.registerRetentionPolicy({
        tenantId: user.uid,
        recordType,
        retentionClass,
        retentionPeriodDays,
        retentionUntil,
        ...(isAdmin && legalHold !== undefined ? { legalHold, legalHoldReason } : {}),
      });

      res.status(201).json({
        success: true,
        policy,
      });
    } catch (err: any) {
      if (err instanceof DataRetentionSecurityError) {
        return res.status(403).json({ error: err.message });
      }
      if (err instanceof DataRetentionValidationError) {
        return res.status(400).json({ error: err.message });
      }
      sendHttpError(res, err, req);
    }
  });

  // Apply or remove legal hold (Privileged Admin Only)
  app.post("/api/intelligence/data-lifecycle/policy/:policyId/legal-hold", requireAdmin, async (req, res) => {
    try {
      const user = (req as any).user;
      const { policyId } = req.params;
      const { legalHold, reason } = req.body || {};

      if (typeof legalHold !== "boolean") {
        return res.status(400).json({ error: "Missing or invalid 'legalHold' boolean field" });
      }

      if (db) {
        dataRetentionService.setFirestoreDb(db);
      }

      // Server-authoritative tenant derivation: lookup policy to verify and derive tenant
      const existingPolicy = await dataRetentionService.getRetentionPolicyAdmin(policyId);
      if (!existingPolicy) {
        return res.status(404).json({ error: `Retention policy '${policyId}' not found` });
      }

      const policy = await dataRetentionService.setLegalHold(
        existingPolicy.tenantId,
        policyId,
        legalHold,
        reason,
        user.uid
      );

      res.json({
        success: true,
        policy,
      });
    } catch (err: any) {
      if (err instanceof DataRetentionSecurityError) {
        return res.status(403).json({ error: err.message });
      }
      if (err instanceof DataRetentionValidationError) {
        return res.status(400).json({ error: err.message });
      }
      sendHttpError(res, err, req);
    }
  });

  // Get retention policy
  app.get("/api/intelligence/data-lifecycle/policy/:policyId", requireAuth, async (req, res) => {
    try {
      const user = (req as any).user;
      const { policyId } = req.params;

      if (db) {
        dataRetentionService.setFirestoreDb(db);
      }

      const policy = await dataRetentionService.getRetentionPolicy(policyId, user.uid);
      if (!policy) {
        return res.status(404).json({ error: "Retention policy not found" });
      }

      res.json({
        success: true,
        policy,
      });
    } catch (err: any) {
      if (err instanceof DataRetentionSecurityError) {
        return res.status(403).json({ error: err.message });
      }
      sendHttpError(res, err, req);
    }
  });

  // Orchestrate lifecycle rights revocation (AT-INTEL-LIFECYCLE-01: fail closed 503/404 on missing targets)
  app.post("/api/intelligence/data-lifecycle/revoke", requireAuth, async (req, res) => {
    try {
      if (!db) {
        return res.status(503).json({ error: "Service Unavailable: Firestore database not initialized." });
      }

      const user = (req as any).user;
      const { rightsId, controlId, provenanceNodeId, reason } = req.body || {};

      if (!reason || typeof reason !== "string") {
        return res.status(400).json({ error: "Missing required 'reason' field" });
      }

      dataRetentionService.setFirestoreDb(db);

      const result = await dataRetentionService.revokeDataLifecycleRights({
        tenantId: user.uid,
        rightsId,
        controlId,
        provenanceNodeId,
        reason,
        updatedBy: user.uid,
      });

      res.json({
        success: true,
        result,
      });
    } catch (err: any) {
      if (err instanceof DataRetentionNotFoundError) {
        return res.status(404).json({ error: err.message });
      }
      if (err instanceof DataRetentionSecurityError) {
        return res.status(403).json({ error: err.message });
      }
      if (err instanceof DataRetentionValidationError) {
        return res.status(400).json({ error: err.message });
      }
      sendHttpError(res, err, req);
    }
  });

  // ==========================================
  // V8.4 — END-USER AI CONSENT, ADMIN GOVERNANCE, BOT AUTO-TRAINING & SECURED PARTNER API GATEWAY
  // ==========================================
  partnerApiKeyService.setFirestoreDb(db);
  botAutoTrainingEngine.setFirestoreDb(db);
  if (db) {
    // Non-blocking warmup so TradeBot immediately has cached UK platform benchmarks
    void botAutoTrainingEngine.getActiveSnapshot(true);
  }
  registerIntelligenceApiRoutes(app, {
    getDb: () => db,
    requireAuth,
    requireAdmin,
    requireAdminMutate: requireAdminTier("financial_operator", "managing AI training & partner API keys"),
    requireCronOrAdmin,
    runWithSchedulerLease,
    sendHttpError,
  });

  // ==========================================
  // BATCH 13 — OUTREACH QUEUE, TELEMETRY, PARTNER LEADS, ECOSYSTEM STATS & FIELD OWNERSHIP GUARDS
  // ==========================================

  // AT-OUTREACH-02: Durable server outbound outreach queue
  app.post("/api/admin/outreach/enqueue", requireAdmin, requireAdminTier("financial_operator", "enqueueing outreach messages"), generalLimiter, async (req, res) => {
    try {
      const adminUser = (req as any).user;
      const record = await enqueueOutreachMessageCommand({
        db,
        adminUid: adminUser.uid,
        adminEmail: adminUser.email || null,
        leadId: req.body?.leadId,
        businessName: req.body?.businessName,
        channel: req.body?.channel,
        recipient: req.body?.recipient,
        subject: req.body?.subject,
        body: req.body?.body,
        campaignName: req.body?.campaignName,
      });
      res.status(202).json({ success: true, record });
    } catch (err: any) {
      sendHttpError(res, err, req);
    }
  });

  app.get("/api/admin/outreach/queue", requireAdmin, async (req, res) => {
    try {
      const limitNum = Number(req.query.limit) || 50;
      const items = await listOutreachQueueCommand(db, limitNum);
      res.json({ success: true, items });
    } catch (err: any) {
      sendHttpError(res, err, req);
    }
  });

  // AT-FIRESTORE-SEARCH-01: Authenticated, rate-limited, schema-bounded search telemetry endpoint
  app.post("/api/telemetry/search-log", requireAuth, generalLimiter, async (req, res) => {
    try {
      if (!db) {
        return res.status(503).json({ error: "Telemetry database unavailable." });
      }
      const caller = (req as any).user;
      const rawQuery = typeof req.body?.query === "string" ? req.body.query.trim().toLowerCase() : "";
      const rawCategory = typeof req.body?.category === "string" ? req.body.category.trim().slice(0, 80) : undefined;
      if (rawQuery.length < 2 || rawQuery.length > 120) {
        return res.status(400).json({ error: "Search query must be between 2 and 120 characters." });
      }

      const payload: Record<string, any> = {
        query: rawQuery,
        userId: caller.uid,
        timestamp: admin.firestore.FieldValue.serverTimestamp(),
      };
      if (rawCategory) payload.category = rawCategory;

      const docRef = await db.collection("search_logs").add(payload);
      res.status(201).json({ success: true, id: docRef.id });
    } catch (err: any) {
      sendHttpError(res, err, req);
    }
  });

  // AT-LEAD-02: Server-verified partner lead attribution endpoint (prevents forged client lead writes & same-day spam)
  app.post("/api/partner-leads", requireAuth, generalLimiter, async (req, res) => {
    try {
      if (!db) {
        return res.status(503).json({ error: "Service Unavailable: database not initialized." });
      }
      const caller = (req as any).user;
      const campaignId = typeof req.body?.campaignId === "string" ? req.body.campaignId.trim() : "";
      if (!campaignId || campaignId.length > 128 || campaignId.includes("/") || campaignId.includes("..")) {
        return res.status(400).json({ error: "A valid campaignId is required." });
      }

      const campaignRef = db.collection("campaigns").doc(campaignId);
      const userRef = db.collection("users").doc(caller.uid);
      const dedupeLeadId = buildPartnerLeadDedupeKey(campaignId, caller.uid);
      const leadRef = db.collection("leads").doc(dedupeLeadId);
      const safeData =
        req.body?.data && typeof req.body.data === "object" && !Array.isArray(req.body.data)
          ? Object.fromEntries(Object.entries(req.body.data).slice(0, 20))
          : {};

      let attributedLeadId = dedupeLeadId;
      let deduplicated = false;
      await db.runTransaction(async (tx: any) => {
        const [campaignSnap, userSnap, existingLeadSnap] = await Promise.all([
          tx.get(campaignRef),
          tx.get(userRef),
          tx.get(leadRef),
        ]);
        if (!campaignSnap.exists) {
          throw new NotFoundError("Partner campaign not found.");
        }
        const campaignData = campaignSnap.data() || {};
        if (campaignData.status !== "active") {
          throw new BadRequestError("Partner campaign is not currently active.");
        }

        const authoritativePartnerId = String(campaignData.partnerId || "").trim();
        if (!authoritativePartnerId) {
          throw new BadRequestError("Campaign has no verified partner attribution.");
        }

        if (existingLeadSnap.exists) {
          deduplicated = true;
          attributedLeadId = leadRef.id;
          return;
        }

        const userData = userSnap.exists ? userSnap.data() || {} : {};
        const authoritativeRole = String(userData.role || "homeowner");

        tx.set(leadRef, {
          partnerId: authoritativePartnerId,
          campaignId,
          userId: caller.uid,
          userRole: authoritativeRole,
          status: "new",
          data: safeData,
          verifiedByServer: true,
          createdAt: admin.firestore.FieldValue.serverTimestamp(),
        });
        tx.update(campaignRef, {
          leads: admin.firestore.FieldValue.increment(1),
          updatedAt: admin.firestore.FieldValue.serverTimestamp(),
        });
        attributedLeadId = leadRef.id;
      });

      res.status(deduplicated ? 200 : 201).json({
        success: true,
        leadId: attributedLeadId,
        deduplicated,
      });
    } catch (err: any) {
      sendHttpError(res, err, req);
    }
  });

  app.post("/api/partner-campaigns/:campaignId/click", requireAuth, generalLimiter, async (req, res) => {
    try {
      if (!db) {
        return res.status(503).json({ error: "Service Unavailable: database not initialized." });
      }
      const campaignId = String(req.params.campaignId || "").trim();
      if (!campaignId || campaignId.length > 128 || campaignId.includes("/") || campaignId.includes("..")) {
        return res.status(400).json({ error: "A valid campaignId is required." });
      }

      const campaignRef = db.collection("campaigns").doc(campaignId);
      await db.runTransaction(async (tx: any) => {
        const snap = await tx.get(campaignRef);
        if (!snap.exists) {
          throw new NotFoundError("Partner campaign not found.");
        }
        const data = snap.data() || {};
        if (data.status !== "active") {
          throw new BadRequestError("Partner campaign is not active.");
        }
        tx.update(campaignRef, {
          clicks: admin.firestore.FieldValue.increment(1),
          updatedAt: admin.firestore.FieldValue.serverTimestamp(),
        });
      });

      res.json({ success: true, campaignId });
    } catch (err: any) {
      sendHttpError(res, err, req);
    }
  });

  // AT-ECOSYSTEM-01: Real aggregated Firestore platform metrics for Ecosystem AI Strategist
  app.get("/api/admin/ecosystem/stats", requireEcosystemAccess, async (req, res) => {
    try {
      if (!db) {
        return res.status(503).json({ error: "Service Unavailable: database not initialized." });
      }

      const [usersCountSnap, jobsCountSnap, campaignsSnap, leadsCountSnap, recentJobsSnap] = await Promise.all([
        db.collection("users").count().get(),
        db.collection("jobs").count().get(),
        db.collection("campaigns").where("status", "==", "active").count().get(),
        db.collection("leads").count().get(),
        db.collection("jobs").orderBy("createdAt", "desc").limit(200).get().catch(() => db.collection("jobs").limit(200).get()),
      ]);

      const categoryCounts = new Map<string, number>();
      for (const d of recentJobsSnap.docs || []) {
        const cat = String(d.data()?.category || "").trim();
        if (cat) categoryCounts.set(cat, (categoryCounts.get(cat) || 0) + 1);
      }
      const topCategories = Array.from(categoryCounts.entries())
        .sort((a, b) => b[1] - a[1])
        .slice(0, 5)
        .map(([cat]) => cat);

      res.json({
        success: true,
        stats: {
          totalUsers: usersCountSnap.data().count || 0,
          totalJobs: jobsCountSnap.data().count || 0,
          activeCampaigns: campaignsSnap.data().count || 0,
          totalLeads: leadsCountSnap.data().count || 0,
          topCategories,
          sampledJobsCount: (recentJobsSnap.docs || []).length,
          aggregatedAt: new Date().toISOString(),
        },
      });
    } catch (err: any) {
      sendHttpError(res, err, req);
    }
  });

  // AT-ADMIN-AUTH-01: Dual-Control Approval Workflow Routes
  app.get("/api/admin/approvals", requireAdmin, async (req, res) => {
    try {
      if (!db) throw new ServiceUnavailableError("Database unavailable.");
      const snap = await db.collection("admin_approval_requests").limit(50).get();
      const approvals = (snap.docs || []).map((d: any) => ({ id: d.id, ...d.data() }));
      res.json({ success: true, approvals, currentAdminTier: (req as any).adminTier });
    } catch (err: any) {
      sendHttpError(res, err, req);
    }
  });

  app.post("/api/admin/approvals", requireAdmin, requireAdminTier("financial_operator", "creating dual-control approval requests"), async (req, res) => {
    try {
      const actor: AdminActor = (req as any).adminActor;
      const result = await createDualControlApprovalRequest(db, actor, req.body || {});
      res.status(201).json({ success: true, ...result });
    } catch (err: any) {
      sendHttpError(res, err, req);
    }
  });

  app.post("/api/admin/approvals/:requestId/review", requireAdmin, requireAdminTier("financial_operator", "reviewing dual-control approval requests"), async (req, res) => {
    try {
      const actor: AdminActor = (req as any).adminActor;
      const { decision, reviewNote } = req.body || {};
      const result = await reviewDualControlApprovalRequest(
        db,
        actor,
        req.params.requestId,
        decision,
        reviewNote
      );
      res.json({ success: true, ...result });
    } catch (err: any) {
      sendHttpError(res, err, req);
    }
  });

  // AT-ADMIN-CTRL-04: Bounded Server Admin Broadcast Fan-Out Queue
  app.post("/api/admin/broadcasts", requireAdmin, requireAdminTier("financial_operator", "dispatching platform broadcasts"), async (req, res) => {
    try {
      const actor: AdminActor = (req as any).adminActor;
      const result = await enqueueAdminBroadcastCommand(db, actor, req.body || {}, process.env);
      res.status(result.status === "partial_failure" ? 207 : 201).json({ success: true, ...result });
    } catch (err: any) {
      sendHttpError(res, err, req);
    }
  });

  app.get("/api/admin/broadcasts", requireAdmin, async (req, res) => {
    try {
      if (!db) throw new ServiceUnavailableError("Database unavailable.");
      const snap = await db.collection("broadcast_fanout_jobs").limit(50).get();
      const jobs = (snap.docs || []).map((d: any) => ({ id: d.id, ...d.data() }));
      res.json({ success: true, jobs });
    } catch (err: any) {
      sendHttpError(res, err, req);
    }
  });

  // AT-ADMIN-CTRL-06: Unified Operational Health & Incident Snapshot
  app.get("/api/admin/operational-health", requireAdmin, async (req, res) => {
    try {
      const snapshot = await getOperationalHealthSnapshot(db);
      res.json({ success: true, health: snapshot });
    } catch (err: any) {
      sendHttpError(res, err, req);
    }
  });

  // AT-ADMIN-CONFIG-02: Versioned Platform Feature Flags Control Plane
  app.get("/api/admin/feature-flags", requireAdmin, async (req, res) => {
    try {
      const data = await listFeatureFlagsCommand(db);
      res.json({ success: true, ...data });
    } catch (err: any) {
      sendHttpError(res, err, req);
    }
  });

  app.put("/api/admin/feature-flags/:flagKey", requireAdmin, requireAdminTier("super_admin", "updating feature flags"), async (req, res) => {
    try {
      const actor: AdminActor = (req as any).adminActor;
      const record = await upsertFeatureFlagCommand(db, actor, req.params.flagKey, req.body || {});
      res.json({ success: true, flag: record });
    } catch (err: any) {
      sendHttpError(res, err, req);
    }
  });

  // Daily Auto-Updating Top-6 Quick-Fill Job Pills (Public Read, Admin Controls & Cron Trigger)
  app.get("/api/quick-fill-pills", generalLimiter, async (req, res) => {
    try {
      const payload = await getActiveQuickFillPillsForClient(db);
      res.setHeader("Cache-Control", "public, max-age=300");
      res.json({ success: true, ...payload });
    } catch (err: any) {
      sendHttpError(res, err, req);
    }
  });

  app.get("/api/admin/quick-fill-pills", requireAdmin, async (req, res) => {
    try {
      const config = await getQuickFillPillsConfig(db);
      res.json({ success: true, config });
    } catch (err: any) {
      sendHttpError(res, err, req);
    }
  });

  app.post(
    "/api/admin/quick-fill-pills",
    requireAdmin,
    requireAdminTier("financial_operator", "updating quick-fill job pills"),
    async (req, res) => {
      try {
        const actor: AdminActor = (req as any).adminActor;
        const config = await saveQuickFillPillsAdminConfigCommand(db, actor, req.body || {});
        res.json({ success: true, config });
      } catch (err: any) {
        sendHttpError(res, err, req);
      }
    }
  );

  app.post(
    "/api/admin/quick-fill-pills/refresh",
    requireAdmin,
    requireAdminTier("financial_operator", "refreshing daily quick-fill job pills"),
    async (req, res) => {
      try {
        const actor: AdminActor = (req as any).adminActor;
        const windowDays =
          typeof req.body?.windowDays === "number" ? req.body.windowDays : undefined;
        const config = await refreshDailyQuickFillPillsCommand(db, {
          windowDays,
          triggeredBy: `admin:${actor.email || actor.uid}`,
        });
        res.json({ success: true, config });
      } catch (err: any) {
        sendHttpError(res, err, req);
      }
    }
  );

  // Note: POST /api/cron/refresh-quick-fill-pills is dispatched via POST /api/cron/:jobName above.

  // Super-Admin 1-Click Monthly AI Spend Reset
  app.post(
    "/api/admin/ai-budget/reset-spend",
    requireAdmin,
    requireAdminTier("super_admin", "resetting monthly AI spend"),
    async (req, res) => {
      try {
        const actor: AdminActor = (req as any).adminActor;
        const reason = typeof req.body?.reason === "string" ? req.body.reason : undefined;
        const result = await resetMonthlyAiSpendCommand(db, actor, reason);
        res.json({ success: true, ...result });
      } catch (err: any) {
        sendHttpError(res, err, req);
      }
    }
  );

  // Admin Trader Portfolio Photo Moderation (removes image across users + public_profiles + subcollection)
  app.post(
    "/api/admin/users/:userId/portfolio/remove",
    requireAdmin,
    requireAdminTier("financial_operator", "moderating trader portfolio media"),
    async (req, res) => {
      try {
        if (!db) throw new ServiceUnavailableError("Database unavailable.");
        const actor: AdminActor = (req as any).adminActor;
        const userId = String(req.params.userId || "").trim();
        const imageUrl = typeof req.body?.imageUrl === "string" ? req.body.imageUrl.trim() : "";
        const reason =
          typeof req.body?.reason === "string" && req.body.reason.trim()
            ? req.body.reason.trim().slice(0, 300)
            : "Removed by platform administrator during portfolio moderation";

        if (!userId || !imageUrl) {
          throw new BadRequestError("userId and imageUrl are required.");
        }

        const userRef = db.collection("users").doc(userId);
        const userSnap = await userRef.get();
        if (!userSnap.exists) {
          throw new NotFoundError(`User '${userId}' not found.`);
        }

        const userData = userSnap.data() || {};
        const filterArray = (arr: any): any[] => {
          if (!Array.isArray(arr)) return [];
          return arr.filter((entry) => {
            if (typeof entry === "string") return entry.trim() !== imageUrl;
            if (entry && typeof entry === "object") {
              const candidate = String(entry.url || entry.imageUrl || entry.src || "").trim();
              return candidate !== imageUrl;
            }
            return true;
          });
        };

        const nextPortfolioImages = filterArray(userData.portfolioImages);
        const nextPortfolio = filterArray(userData.portfolio);
        const nextGallery = filterArray(userData.gallery);
        const nextWorkPhotos = filterArray(userData.workPhotos);
        const nextPortfolioItems = filterArray(userData.portfolioItems);
        const nowIso = new Date().toISOString();

        const patch: Record<string, any> = {
          portfolioImages: nextPortfolioImages,
          portfolio: nextPortfolio,
          gallery: nextGallery,
          workPhotos: nextWorkPhotos,
          portfolioItems: nextPortfolioItems,
          updatedAt: nowIso,
        };

        await userRef.set(patch, { merge: true });

        try {
          const publicRef = db.collection("public_profiles").doc(userId);
          const publicSnap = await publicRef.get();
          if (publicSnap.exists) {
            await publicRef.set(patch, { merge: true });
          }
        } catch (pubErr) {
          console.warn("[Admin Portfolio Moderation] public_profiles sync warning:", pubErr);
        }

        try {
          const itemsSnap = await userRef.collection("portfolioItems").limit(50).get();
          for (const d of itemsSnap.docs || []) {
            const dData = d.data() || {};
            const candidate = String(dData.url || dData.imageUrl || dData.src || "").trim();
            if (candidate === imageUrl) {
              await d.ref.delete();
            }
          }
        } catch (subErr) {
          console.warn("[Admin Portfolio Moderation] portfolioItems subcollection cleanup warning:", subErr);
        }

        await db.collection("admin_audit_logs").add({
          action: "TRADER_PORTFOLIO_PHOTO_REMOVED",
          adminUid: actor.uid,
          adminEmail: actor.email || "",
          adminTier: actor.tier,
          targetUserId: userId,
          removedImageUrl: imageUrl,
          reason,
          timestamp: nowIso,
        });

        res.json({
          success: true,
          userId,
          removedImageUrl: imageUrl,
          remainingCount: nextPortfolioImages.length,
        });
      } catch (err: any) {
        sendHttpError(res, err, req);
      }
    }
  );

  // AT-CJ-CHAT-03: In-context Chat Report / Block Participant APIs
  app.get("/api/chat/blocks", requireAuth, generalLimiter, async (req, res) => {
    try {
      const caller = (req as any).user;
      const data = await listUserChatBlocksCommand(db, caller.uid);
      res.json({ success: true, ...data });
    } catch (err: any) {
      sendHttpError(res, err, req);
    }
  });

  app.post("/api/chat/report-block", requireAuth, generalLimiter, async (req, res) => {
    try {
      const caller = (req as any).user;
      const result = await reportOrBlockChatParticipantCommand(
        db,
        { uid: caller.uid, email: caller.email },
        req.body || {}
      );
      res.status(201).json({ success: true, ...result });
    } catch (err: any) {
      sendHttpError(res, err, req);
    }
  });

  app.delete("/api/chat/blocks/:targetUserId", requireAuth, generalLimiter, async (req, res) => {
    try {
      const caller = (req as any).user;
      const result = await unblockChatParticipantCommand(db, caller.uid, req.params.targetUserId);
      res.json({ success: true, ...result });
    } catch (err: any) {
      sendHttpError(res, err, req);
    }
  });

  // AT-FIELD-01: Ownership-immutable update endpoints for field_agents and dispatch_routes
  app.patch("/api/field-agents/:id", requireAuth, generalLimiter, async (req, res) => {
    try {
      const caller = (req as any).user;
      const isAdminUser = await checkIsAdmin(caller);
      const result = await updateFieldEntityWithOwnershipGuard({
        db,
        collectionName: "field_agents",
        entityId: req.params.id,
        callerUid: caller.uid,
        isAdmin: isAdminUser,
        updates: req.body || {},
      });
      res.json({ success: true, ...result });
    } catch (err: any) {
      sendHttpError(res, err, req);
    }
  });

  app.patch("/api/dispatch-routes/:id", requireAuth, generalLimiter, async (req, res) => {
    try {
      const caller = (req as any).user;
      const isAdminUser = await checkIsAdmin(caller);
      const result = await updateFieldEntityWithOwnershipGuard({
        db,
        collectionName: "dispatch_routes",
        entityId: req.params.id,
        callerUid: caller.uid,
        isAdmin: isAdminUser,
        updates: req.body || {},
      });
      res.json({ success: true, ...result });
    } catch (err: any) {
      sendHttpError(res, err, req);
    }
  });

  // Request deletion
  app.post("/api/intelligence/data-lifecycle/deletion-request", requireAuth, async (req, res) => {
    try {
      const user = (req as any).user;
      const { recordType, recordId, reason } = req.body || {};

      if (!recordType || !recordId || !reason) {
        return res.status(400).json({ error: "Missing required fields: recordType, recordId, reason" });
      }

      if (db) {
        dataRetentionService.setFirestoreDb(db);
      }

      const request = await dataRetentionService.requestDeletion({
        tenantId: user.uid,
        recordType,
        recordId,
        reason,
        requestedBy: user.uid,
      });

      res.status(201).json({
        success: true,
        request,
      });
    } catch (err: any) {
      if (err instanceof DataRetentionSecurityError) {
        return res.status(403).json({ error: err.message });
      }
      if (err instanceof DataRetentionValidationError) {
        return res.status(400).json({ error: err.message });
      }
      sendHttpError(res, err, req);
    }
  });

  // Process approved deletion (Security Remediation A: Server-Authoritative target resolution; client targetCollection removed)
  app.post("/api/intelligence/data-lifecycle/process-deletion", requireAuth, async (req, res) => {
    try {
      const user = (req as any).user;
      const { requestId } = req.body || {};

      if (!requestId) {
        return res.status(400).json({ error: "Missing required 'requestId' field" });
      }

      if (db) {
        dataRetentionService.setFirestoreDb(db);
      }

      const completed = await dataRetentionService.processDeletion({
        tenantId: user.uid,
        requestId,
        processedBy: user.uid,
      });

      res.json({
        success: true,
        request: completed,
      });
    } catch (err: any) {
      if (err instanceof DataRetentionSecurityError) {
        return res.status(403).json({ error: err.message });
      }
      if (err instanceof DataRetentionValidationError) {
        return res.status(400).json({ error: err.message });
      }
      sendHttpError(res, err, req);
    }
  });

  // Get deletion request
  app.get("/api/intelligence/data-lifecycle/:requestId", requireAuth, async (req, res) => {
    try {
      const user = (req as any).user;
      const { requestId } = req.params;

      if (db) {
        dataRetentionService.setFirestoreDb(db);
      }

      const request = await dataRetentionService.getDeletionRequest(requestId, user.uid);
      if (!request) {
        return res.status(404).json({ error: "Deletion request not found" });
      }

      res.json({
        success: true,
        request,
      });
    } catch (err: any) {
      if (err instanceof DataRetentionSecurityError) {
        return res.status(403).json({ error: err.message });
      }
      sendHttpError(res, err, req);
    }
  });

  // AT-MOBILE-03: Server-served parameterized mobile deep-link manifests validated against placeholders
  app.get("/.well-known/assetlinks.json", (_req, res) => {
    const result = buildAndroidAssetLinksPayload(process.env);
    if (!result.configured || !result.payload) {
      return res.status(503).json({
        error: result.reason || "Android App Links signing identity is not configured.",
        code: "ANDROID_ASSETLINKS_UNCONFIGURED",
      });
    }
    res.setHeader("Content-Type", "application/json; charset=utf-8");
    res.setHeader("Cache-Control", "public, max-age=300");
    return res.status(200).json(result.payload);
  });

  app.get("/.well-known/apple-app-site-association", (_req, res) => {
    const result = buildAppleAppSiteAssociationPayload(process.env);
    if (!result.configured || !result.payload) {
      return res.status(503).json({
        error: result.reason || "iOS Universal Links Team ID is not configured.",
        code: "IOS_AASA_UNCONFIGURED",
      });
    }
    res.setHeader("Content-Type", "application/json; charset=utf-8");
    res.setHeader("Cache-Control", "public, max-age=300");
    return res.status(200).json(result.payload);
  });

  // Fallback 404 JSON handler for unmatched /api/* routes to prevent HTML index.html responses
  app.all("/api/*", (req, res) => {
    res.status(404).json({ error: `API endpoint not found: ${req.method} ${req.path}` });
  });

  const isAiStudioPreviewHostReq = (req: express.Request): boolean => {
    const host = String(req.hostname || req.headers.host || "").split(":")[0].toLowerCase();
    return (
      /^ais-(dev|pre)-[a-z0-9-]+\.run\.app$/i.test(host) ||
      host.endsWith(".aistudio.google.com") ||
      host.endsWith(".ai.studio") ||
      host.endsWith(".usercontent.goog")
    );
  };

  // In dev or AI Studio preview containers/hosts, serve a self-unregistering cleanup Service Worker for /sw.js
  // so no cached Workbox SW can ever hijack preview navigations or trigger 100+ request precache / reload storms.
  app.get("/sw.js", (req, res, next) => {
    if (process.env.NODE_ENV === "production" && !isAiStudioContainer && !isAiStudioPreviewHostReq(req)) {
      return next();
    }
    res.setHeader("Content-Type", "application/javascript; charset=utf-8");
    res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate");
    res.setHeader("Pragma", "no-cache");
    res.setHeader("Expires", "0");
    res.status(200).send(
      `self.addEventListener("install", () => { self.skipWaiting(); });\n` +
      `self.addEventListener("activate", (event) => {\n` +
      `  event.waitUntil((async () => {\n` +
      `    try { const keys = await caches.keys(); await Promise.all(keys.map((k) => caches.delete(k))); } catch {}\n` +
      `    try { await self.registration.unregister(); } catch {}\n` +
      `  })());\n` +
      `});\n`
    );
  });

  app.get("/registerSW.js", (req, res, next) => {
    if (process.env.NODE_ENV === "production" && !isAiStudioContainer && !isAiStudioPreviewHostReq(req)) {
      return next();
    }
    res.setHeader("Content-Type", "application/javascript; charset=utf-8");
    res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate");
    res.status(200).send("/* Service Worker disabled in development preview */\n");
  });

  // Serve prebuilt dist/ in production AND in AI Studio preview containers (whenever dist/index.html exists)
  // because AI Studio's ingress proxy rate-limits high burst traffic ("Rate exceeded." HTTP 429)
  // when Vite dev mode fans out 80+ unbundled ES module requests on a single page load.
  // Evaluated dynamically (short TTL cache) so booting before `npm run build` finishes never locks the server in Vite dev mode.
  const distPath = path.join(process.cwd(), "dist");
  const distIndexPath = path.join(distPath, "index.html");
  let cachedHasDist = fs.existsSync(distIndexPath);
  let lastDistCheckAt = Date.now();
  const hasPrebuiltDist = (): boolean => {
    if (process.env.NODE_ENV === "production") return true;
    const now = Date.now();
    if (now - lastDistCheckAt > 1500) {
      cachedHasDist = fs.existsSync(distIndexPath);
      lastDistCheckAt = now;
    }
    return cachedHasDist;
  };
  const shouldServePrebuiltDist = (req: express.Request): boolean =>
    process.env.NODE_ENV === "production" ||
    ((isAiStudioContainer || isAiStudioPreviewHostReq(req)) && hasPrebuiltDist());

  let viteServerInstance: ViteDevServer | null = null;
  let vitePromise: Promise<ViteDevServer> | null = null;
  const getOrInitViteServer = () => {
    if (!vitePromise) {
      const hmrDisabled = process.env.DISABLE_HMR === "true" || isAiStudioContainer;
      vitePromise = import("vite")
        .then(({ createServer: createViteServer }) =>
          createViteServer({
            server: {
              middlewareMode: true,
              ...(hmrDisabled ? { hmr: false } : {}),
            },
            appType: "spa",
          })
        )
        .then((v) => {
          viteServerInstance = v;
          return v;
        })
        .catch((err) => {
          vitePromise = null;
          console.error("[Vite] Failed to initialize dev middleware:", err);
          throw err;
        });
    }
    return vitePromise;
  };

  const distStaticMiddleware = express.static(distPath, {
    setHeaders: (res, filePath) => {
      if (filePath.endsWith('sw.js') || filePath.endsWith('registerSW.js') || filePath.endsWith('manifest.webmanifest') || filePath.endsWith('manifest.json') || filePath.endsWith('index.html')) {
        res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
        res.setHeader('Pragma', 'no-cache');
        res.setHeader('Expires', '0');
      } else if (filePath.includes(`${path.sep}assets${path.sep}`)) {
        res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
      }
    }
  });

  app.use((req, res, next) => {
    if (!shouldServePrebuiltDist(req)) {
      if (viteServerInstance) {
        return viteServerInstance.middlewares(req, res, next);
      }
      return getOrInitViteServer()
        .then((v) => v.middlewares(req, res, next))
        .catch(next);
    }

    let decodedPath: string;
    try {
      decodedPath = decodeURIComponent(req.path);
    } catch {
      return res.status(404).end();
    }
    if (decodedPath.includes("\0")) {
      return res.status(404).end();
    }
    const collapsedPath = decodedPath.replace(/\\+/g, "/").replace(/\/+/g, "/");
    const normalizedPath = (path.posix.normalize(collapsedPath).replace(/\/+$/, "")) || "/";
    if (
      /^\/server\.cjs(\.map)?(\/|$)/i.test(normalizedPath) ||
      /^\/assets\/aistudio(\/|$)/i.test(normalizedPath) ||
      /\.map$/i.test(normalizedPath)
    ) {
      return res.status(404).end();
    }
    return distStaticMiddleware(req, res, next);
  });

  app.get("*", (req, res, next) => {
    if (!shouldServePrebuiltDist(req)) {
      return next();
    }
    if (/^\/assets\//i.test(req.path) || /\.(?:js|mjs|css|map|wasm)$/i.test(req.path)) {
      res.setHeader('Cache-Control', 'no-store');
      return res.status(404).type('text/plain').send('Asset not found');
    }
    res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
    res.setHeader('Pragma', 'no-cache');
    res.setHeader('Expires', '0');
    res.sendFile(distIndexPath);
  });

  // Terminal Express error-handling middleware: guarantees sanitized JSON responses
  // and prevents raw Express HTML stack traces (e.g. malformed JSON body parse errors).
  app.use((err: any, req: express.Request, res: express.Response, next: express.NextFunction) => {
    if (res.headersSent) {
      return next(err);
    }
    if (err?.type === "entity.parse.failed" || (err instanceof SyntaxError && (err as { status?: number }).status === 400 && "body" in err)) {
      return res.status(400).json({
        error: "Invalid JSON request body.",
        code: "INVALID_JSON",
      });
    }
    if (err?.type === "entity.too.large" || err?.status === 413) {
      return res.status(413).json({
        error: "Request payload exceeds the maximum allowed size.",
        code: "PAYLOAD_TOO_LARGE",
      });
    }
    return sendHttpError(res, err, req);
  });

  return new Promise((resolve, reject) => {
    const serverInstance = app.listen(PORT, "0.0.0.0", () => {
      console.log(`AnyTrader UK server running on http://localhost:${PORT}`);
      const preflight = runProductionChecks(process.env, db);
      const policy = evaluateStartupPreflightPolicy(preflight, process.env);
      console.log(
        `[V6 Pre-Flight Gate] Overall Status: ${preflight.overallStatus} (${preflight.checks.filter(c => c.status === "FAIL").length} fails, ${preflight.checks.filter(c => c.status === "WARN").length} warns)`
      );
      if (policy.blockProtectedTraffic) {
        runtimeReadinessGate.setBlocked(true, policy.degradedReason);
        console.warn(
          "[Pre-Flight] FAIL-CLOSED: Production readiness gate engaged (protected /api/* routes returning 503 & schedulers paused until live /api/ready succeeds):",
          policy.failedChecks
        );
        if (policy.shouldExitProcess) {
          console.error("[Pre-Flight] STRICT_PREFLIGHT_EXIT is enabled. Terminating process.");
          process.exit(1);
        }
      }
      resolve(serverInstance);
    });
    serverInstance.on("error", (err) => {
      reject(err);
    });

    // Graceful Cloud Run / container shutdown on SIGTERM & SIGINT
    let isShuttingDown = false;
    const handleGracefulShutdown = (signal: string) => {
      if (isShuttingDown) return;
      isShuttingDown = true;
      console.log(`[Shutdown] Received ${signal}. Stopping background workers and draining HTTP connections...`);
      try {
        intelligenceTaskQueue.stopWorker();
      } catch (stopErr) {
        console.warn("[Shutdown] Error stopping intelligenceTaskQueue:", stopErr);
      }
      const forceExitTimer = setTimeout(() => {
        console.warn("[Shutdown] Force-exiting after drain timeout.");
        process.exit(0);
      }, isProd ? 10_000 : 2_000);
      if (typeof forceExitTimer.unref === "function") {
        forceExitTimer.unref();
      }
      const closeVitePromise = viteServerInstance
        ? viteServerInstance.close().catch((viteCloseErr) => {
            console.warn("[Shutdown] Vite close notice:", viteCloseErr);
          })
        : Promise.resolve();

      void closeVitePromise.finally(() => {
        serverInstance.close((closeErr) => {
          clearTimeout(forceExitTimer);
          if (closeErr && (closeErr as any)?.code !== "ERR_SERVER_NOT_RUNNING") {
            console.error("[Shutdown] HTTP server close error:", closeErr);
            process.exit(1);
          }
          console.log("[Shutdown] Clean shutdown complete.");
          process.exit(0);
        });
        // Immediately drop idle keep-alive sockets (and all sockets in dev) so port 3000 frees instantly on restart
        if (typeof (serverInstance as any).closeIdleConnections === "function") {
          (serverInstance as any).closeIdleConnections();
        }
        if (!isProd && typeof (serverInstance as any).closeAllConnections === "function") {
          (serverInstance as any).closeAllConnections();
        }
      });
    };
    process.once("SIGTERM", () => handleGracefulShutdown("SIGTERM"));
    process.once("SIGINT", () => handleGracefulShutdown("SIGINT"));
  });
}

export async function bootstrap() {
  const hooks: BootstrapLifecycleHooks = {
    initFirebase: initializeFirebaseAdminAsync,
    verifyFirestore: async (firestoreDb) => {
      // Strictly fail-closed without swallowing errors
      const timeoutMs = process.env.NODE_ENV === "production" ? 3000 : 1500;
      return verifyFirestoreReadiness(firestoreDb, timeoutMs);
    },
    queue: intelligenceTaskQueue,
    registerHandlers: registerIntelligenceTaskHandlers,
    startWorker: () => {
      intelligenceTaskQueue.setMaintenanceCheck(() => isMaintenanceModeActive({ db }));
      intelligenceTaskQueue.startWorker(5000);
    },
    startSyncWorkers: (firestoreDb) => {
      db = firestoreDb;
      startInstantMatchEngine(firestoreDb, {
        dispatchFcmPush: (payload) =>
          dispatchAuthoritativeFcmPush(firestoreDb, getFirebaseMessagingClient(), payload),
        flushSmsQueue: () => processSmsQueue(),
        dispatchFallbackLeads: ({ jobId, callerUid }) =>
          distributeJobLeadsAuthoritative({
            db: firestoreDb,
            jobId,
            callerUid,
            maxRecipients: 25,
            wave: 1,
            forceRedistribute: true,
            isPaidBoost: false,
            onSmsEnqueued: () => processSmsQueue(),
            dispatchFcmPush: (payload) =>
              dispatchAuthoritativeFcmPush(firestoreDb, getFirebaseMessagingClient(), payload),
          }),
      });
      startCategoryRegistrySyncWorker(firestoreDb);
      startPublicJobCardsSync(firestoreDb);
      startPublicPropertiesSync(firestoreDb);
      startPublicAdsSync(firestoreDb);
    },
    startBackgroundSchedulers: () => startBackgroundSchedulers(),
    startMatchingSystem: () => startMatchingSystem(),
    startHttpServer: () => startServer(),
  };

  try {
    const result = await runBootstrapSequence(hooks);
    isApplicationReady = true;
    bootstrapError = null;
    return result;
  } catch (err: any) {
    isApplicationReady = false;
    bootstrapError = err?.message || String(err);
    throw err;
  }
}

// Defensive process-level guard so late/orphaned background gRPC or credential
// rejections (e.g., Firestore Admin probe without IAM in preview) cannot crash the HTTP server.
process.on("unhandledRejection", (reason: any) => {
  const msg = reason?.message || String(reason);
  const isExpectedCredentialBoundary =
    msg.includes("PERMISSION_DENIED") ||
    msg.includes("UNAUTHENTICATED") ||
    msg.includes("Could not load the default credentials");
  if (isExpectedCredentialBoundary) {
    console.warn("[Process] Suppressed expected background Firebase credential rejection:", msg);
    return;
  }
  console.error("[Process] Unhandled promise rejection:", reason);
});

// Authoritative bootstrap startup
bootstrap().catch((err) => {
  const errMsg = err?.message || String(err);
  const isExpectedCredentialBoundary =
    errMsg.includes("PERMISSION_DENIED") ||
    errMsg.includes("UNAUTHENTICATED") ||
    errMsg.includes("Could not load the default credentials");
  if (isExpectedCredentialBoundary) {
    console.log(
      "[Bootstrap] Admin SDK runtime credentials unavailable for external Firebase project; running fail-closed in client SPA ingress mode (background workers paused)."
    );
  } else {
    console.warn("[Bootstrap] Background intelligence worker bootstrap notice (client SPA ingress active):", errMsg);
  }
  // Bind port 3000 for platform health probes, diagnostic ingress, and client UI serving
  // (workers, sync, and schedulers remain unstarted).
  console.log("[Bootstrap] Starting HTTP server on port 3000 for client serving & API ingress...");
  startServer().catch((serverErr) => {
    console.error("[Server] Error binding HTTP server:", serverErr);
  });
});

