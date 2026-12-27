import React, { useEffect, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import {
  ShieldCheck,
  Users,
  CheckCircle2,
  AlertTriangle,
  Loader2,
  ArrowRight,
  MailCheck,
  RefreshCw,
  LogOut,
  MapPin,
} from "lucide-react";
import { useAuth } from "./AuthProvider";
import { auth, sendVerificationEmail } from "../firebase";
import {
  savePendingLoginRedirect,
  clearPendingLoginRedirect,
} from "@/src/lib/authRedirect";
import { isIncompleteBusinessTeamStubProfile } from "@/src/lib/invitationOnboarding";

interface InviteAcceptPageProps {
  kind: "admin" | "business_team";
}

interface AcceptedStaffSummary {
  role?: string;
  allowedPortals?: string[];
  assignedLocation?: string;
  memberId?: string;
}

export default function InviteAcceptPage({ kind }: InviteAcceptPageProps) {
  const { user, profile, isAuthReady, logout } = useAuth();
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();

  const invitationId = (searchParams.get("id") || "").trim();
  const token = (searchParams.get("token") || "").trim();

  const [status, setStatus] = useState<
    "idle" | "needs_verification" | "verifying" | "success" | "error"
  >("idle");
  const [message, setMessage] = useState<string>("");
  const [destination, setDestination] = useState<string>(
    kind === "admin" ? "/admin" : "/dashboard"
  );
  const [acceptedSummary, setAcceptedSummary] =
    useState<AcceptedStaffSummary | null>(null);
  const [retryNonce, setRetryNonce] = useState<number>(0);
  const [resendingEmail, setResendingEmail] = useState<boolean>(false);
  const [resendNotice, setResendNotice] = useState<string>("");
  const [checkingVerification, setCheckingVerification] =
    useState<boolean>(false);

  const buildInvitePath = () =>
    `${kind === "admin" ? "/admin-invite" : "/team-invite"}?id=${encodeURIComponent(
      invitationId
    )}&token=${encodeURIComponent(token)}`;

  useEffect(() => {
    if (!isAuthReady) return;

    if (!invitationId || !token) {
      setStatus("error");
      setMessage(
        "This invitation link is incomplete or missing its verification token."
      );
      return;
    }

    if (!user) {
      savePendingLoginRedirect(buildInvitePath());
      setStatus("idle");
      return;
    }

    // For remote Admin Staff invitations, enforce verified email interactively
    // instead of firing an unverified POST that fails with a dead-end 403.
    if (kind === "admin" && !user.emailVerified) {
      savePendingLoginRedirect(buildInvitePath());
      setStatus("needs_verification");
      setMessage(
        `Please verify your email address (${user.email || "your invited email"}) using the link in your inbox before activating remote staff access.`
      );
      return;
    }

    let cancelled = false;

    const accept = async () => {
      setStatus("verifying");
      setMessage("");
      try {
        const idToken = await user.getIdToken(true);
        const endpoint =
          kind === "admin"
            ? `/api/admin/invitations/${encodeURIComponent(invitationId)}/accept`
            : `/api/business/team/invitations/${encodeURIComponent(invitationId)}/accept`;

        const res = await fetch(endpoint, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${idToken}`,
          },
          body: JSON.stringify({ token }),
        });

        const data = await res.json().catch(() => ({} as any));
        if (!res.ok) {
          throw new Error(
            data?.error || "Invitation could not be verified or has expired."
          );
        }

        // Refresh ID token claims for admin/ecosystem_manager invitations
        if (kind === "admin") {
          await user.getIdToken(true).catch(() => {});
        }

        if (cancelled) return;
        clearPendingLoginRedirect();

        const isEcoOnly = data?.role === "ecosystem_manager";
        const nextDest =
          kind === "admin"
            ? isEcoOnly
              ? "/ecosystem"
              : "/admin"
            : "/dashboard";
        setDestination(nextDest);
        setAcceptedSummary({
          role: data?.role,
          allowedPortals: Array.isArray(data?.allowedPortals)
            ? data.allowedPortals
            : undefined,
          assignedLocation: data?.assignedLocation || undefined,
          memberId: data?.memberId || undefined,
        });
        setStatus("success");
        setMessage(
          kind === "admin"
            ? isEcoOnly
              ? "Your Ecosystem Manager staff invitation has been accepted and your permissions are now active."
              : "Your Admin Staff invitation has been accepted and your remote portal permissions are now active."
            : `You have joined ${
                data?.businessName || "the business team"
              } as a team member on AnyTrader.`
        );
      } catch (err: any) {
        if (cancelled) return;
        setStatus("error");
        setMessage(
          err?.message || "Unable to accept this invitation right now."
        );
      }
    };

    void accept();

    return () => {
      cancelled = true;
    };
  }, [isAuthReady, user, user?.emailVerified, invitationId, token, kind, retryNonce]);

  const handleCheckEmailVerified = async () => {
    if (!user) return;
    setCheckingVerification(true);
    setResendNotice("");
    try {
      await user.reload();
      await user.getIdToken(true);
      const refreshedUser = auth.currentUser || user;
      if (refreshedUser?.emailVerified) {
        setRetryNonce((n) => n + 1);
      } else {
        setResendNotice(
          "Your email is not verified yet. Please click the verification link sent to your inbox (and check spam), then try again."
        );
      }
    } catch (err: any) {
      setResendNotice(
        err?.message || "Could not refresh verification status. Please try again."
      );
    } finally {
      setCheckingVerification(false);
    }
  };

  const handleResendVerification = async () => {
    if (!user) return;
    setResendingEmail(true);
    setResendNotice("");
    try {
      await sendVerificationEmail(user);
      setResendNotice(
        `Verification email sent to ${user.email || "your inbox"}. Click the link inside, then return here and press "I've Verified My Email".`
      );
    } catch (err: any) {
      setResendNotice(
        err?.code === "auth/too-many-requests"
          ? "A verification email was already sent recently. Please check your inbox and spam folder."
          : err?.message || "Unable to resend verification email right now."
      );
    } finally {
      setResendingEmail(false);
    }
  };

  const handleSwitchAccount = async () => {
    const targetPath = buildInvitePath();
    savePendingLoginRedirect(targetPath);
    try {
      await logout();
    } catch {
      // Proceed to login even if signOut reports an error
    }
    navigate(`/login?redirect=${encodeURIComponent(targetPath)}`, {
      replace: true,
    });
  };

  const title =
    kind === "admin"
      ? "AnyEcosystem Admin Staff Invitation"
      : "AnyTrader Business Team Invitation";

  return (
    <div className="min-h-screen bg-slate-50 flex items-center justify-center p-4">
      <div className="w-full max-w-md bg-white border border-black rounded-2xl p-6 sm:p-8 shadow-xl space-y-6 text-center">
        <div className="w-14 h-14 mx-auto rounded-2xl bg-slate-900 text-white border border-black flex items-center justify-center">
          {kind === "admin" ? (
            <ShieldCheck className="w-7 h-7" />
          ) : (
            <Users className="w-7 h-7" />
          )}
        </div>

        <div className="space-y-1.5">
          <h1 className="text-xl font-black text-black">{title}</h1>
          {!user && isAuthReady && invitationId && token && (
            <p className="text-sm font-medium text-black">
              Sign in or create an account using your invited email address to
              verify and activate your remote access.
            </p>
          )}
        </div>

        {!user && isAuthReady && invitationId && token && (
          <button
            type="button"
            onClick={() => {
              const targetPath = buildInvitePath();
              savePendingLoginRedirect(targetPath);
              navigate(`/login?redirect=${encodeURIComponent(targetPath)}`);
            }}
            className="w-full py-3 px-4 rounded-xl bg-blue-600 hover:bg-blue-700 text-white border border-black font-black text-sm flex items-center justify-center gap-2 cursor-pointer"
          >
            <span>Sign In or Create Account to Accept</span>
            <ArrowRight className="w-4 h-4" />
          </button>
        )}

        {status === "needs_verification" && user && (
          <div className="space-y-4">
            <div className="p-4 rounded-xl bg-amber-50 border border-black text-left flex items-start gap-3">
              <MailCheck className="w-5 h-5 text-amber-800 shrink-0 mt-0.5" />
              <div className="space-y-1">
                <p className="text-xs font-black text-black uppercase tracking-wide">
                  Email Verification Required
                </p>
                <p className="text-xs font-medium text-black leading-relaxed">
                  {message}
                </p>
              </div>
            </div>

            {resendNotice && (
              <div className="p-3 rounded-xl bg-slate-50 border border-black text-left">
                <p className="text-xs font-bold text-black leading-relaxed">
                  {resendNotice}
                </p>
              </div>
            )}

            <div className="space-y-2.5">
              <button
                type="button"
                disabled={checkingVerification}
                onClick={handleCheckEmailVerified}
                className="w-full py-3 px-4 rounded-xl bg-slate-900 hover:bg-slate-800 text-white border border-black font-black text-sm flex items-center justify-center gap-2 cursor-pointer disabled:opacity-60"
              >
                {checkingVerification ? (
                  <Loader2 className="w-4 h-4 animate-spin" />
                ) : (
                  <RefreshCw className="w-4 h-4" />
                )}
                <span>I&apos;ve Verified My Email — Continue</span>
              </button>

              <button
                type="button"
                disabled={resendingEmail}
                onClick={handleResendVerification}
                className="w-full py-2.5 px-4 rounded-xl bg-white hover:bg-slate-100 text-black border border-black font-bold text-xs flex items-center justify-center gap-2 cursor-pointer disabled:opacity-60"
              >
                {resendingEmail ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <MailCheck className="w-3.5 h-3.5" />
                )}
                <span>Resend Verification Email</span>
              </button>

              <button
                type="button"
                onClick={handleSwitchAccount}
                className="w-full py-2 px-4 rounded-xl bg-white hover:bg-slate-100 text-black border border-black font-bold text-xs flex items-center justify-center gap-2 cursor-pointer"
              >
                <LogOut className="w-3.5 h-3.5" />
                <span>Sign Out &amp; Use a Different Email</span>
              </button>
            </div>
          </div>
        )}

        {status === "verifying" && (
          <div className="py-4 flex flex-col items-center gap-3">
            <Loader2 className="w-8 h-8 text-blue-600 animate-spin" />
            <p className="text-sm font-bold text-black">
              Verifying your invitation token...
            </p>
          </div>
        )}

        {status === "success" &&
          (() => {
            const teamMemberNeedsOnboarding =
              kind === "business_team" &&
              (!profile || isIncompleteBusinessTeamStubProfile(profile));
            const targetRoute = teamMemberNeedsOnboarding ? "/" : destination;
            const buttonLabel =
              kind === "admin"
                ? acceptedSummary?.role === "ecosystem_manager"
                  ? "Open Ecosystem Portal"
                  : "Open Admin Portal"
                : teamMemberNeedsOnboarding
                ? "Complete Profile Setup"
                : "Go to Dashboard";

            return (
              <div className="space-y-4">
                <div className="p-4 rounded-xl bg-emerald-50 border border-black text-left space-y-2.5">
                  <div className="flex items-start gap-3">
                    <CheckCircle2 className="w-5 h-5 text-emerald-700 shrink-0 mt-0.5" />
                    <p className="text-xs font-bold text-black leading-relaxed">
                      {message}
                      {teamMemberNeedsOnboarding
                        ? " Complete your short profile setup to access your workspace."
                        : ""}
                    </p>
                  </div>
                  {kind === "admin" && acceptedSummary && (
                    <div className="flex flex-wrap items-center gap-1.5 pt-2 border-t border-black/15">
                      {acceptedSummary.memberId && (
                        <span className="px-2 py-0.5 rounded-md bg-white border border-black text-[10px] font-black text-black">
                          ID: {acceptedSummary.memberId}
                        </span>
                      )}
                      {acceptedSummary.allowedPortals?.map((portal) => (
                        <span
                          key={portal}
                          className="px-2 py-0.5 rounded-md bg-white border border-black text-[10px] font-black uppercase text-black"
                        >
                          {portal}
                        </span>
                      ))}
                      {acceptedSummary.assignedLocation && (
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-amber-50 border border-black text-[10px] font-black text-black">
                          <MapPin className="w-3 h-3" />
                          {acceptedSummary.assignedLocation}
                        </span>
                      )}
                    </div>
                  )}
                </div>
                <button
                  type="button"
                  onClick={() => navigate(targetRoute, { replace: true })}
                  className="w-full py-3 px-4 rounded-xl bg-slate-900 hover:bg-slate-800 text-white border border-black font-black text-sm flex items-center justify-center gap-2 cursor-pointer"
                >
                  <span>{buttonLabel}</span>
                  <ArrowRight className="w-4 h-4" />
                </button>
              </div>
            );
          })()}

        {status === "error" && (
          <div className="space-y-3">
            <div className="p-4 rounded-xl bg-red-50 border border-black text-left flex items-start gap-3">
              <AlertTriangle className="w-5 h-5 text-red-700 shrink-0 mt-0.5" />
              <p className="text-xs font-bold text-black leading-relaxed">
                {message}
              </p>
            </div>
            {user && invitationId && token && (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => setRetryNonce((n) => n + 1)}
                  className="w-full py-2.5 px-4 rounded-xl bg-slate-900 hover:bg-slate-800 text-white border border-black font-black text-xs flex items-center justify-center gap-1.5 cursor-pointer"
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                  <span>Retry Verification</span>
                </button>
                <button
                  type="button"
                  onClick={handleSwitchAccount}
                  className="w-full py-2.5 px-4 rounded-xl bg-white hover:bg-slate-100 text-black border border-black font-black text-xs flex items-center justify-center gap-1.5 cursor-pointer"
                >
                  <LogOut className="w-3.5 h-3.5" />
                  <span>Switch Account</span>
                </button>
              </div>
            )}
            <button
              type="button"
              onClick={() => navigate("/", { replace: true })}
              className="w-full py-3 px-4 rounded-xl bg-white hover:bg-slate-100 text-black border border-black font-black text-sm cursor-pointer"
            >
              Return Home
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
