// What is stored for each invitation (one JSON file per invitation, see index.ts).

import type { InvitationConfig, Lang } from '../src/shared/invitation';
import type { Tracking } from '../src/shared/tracking';
import type { NotifySettings } from '../src/shared/notify';
import type { CheckinSettings } from '../src/shared/checkin';
import type { Outreach } from '../src/shared/guests';
import type { Activity, Brief, Feedback, Manage } from '../src/shared/project';

export type FeedbackRecord = Feedback & {
  /** Fingerprint of the approved version (an approval holds for exactly that content) */
  hash?: string;
};

export interface InvitationRecord {
  id: string;
  draft: InvitationConfig;
  published: InvitationConfig | null;
  publishedAt: string | null;
  editTokenHash: string;
  /** Read-only token for the client preview link (shows missing items in red) */
  previewToken: string;
  /** Token of the client's own page: information, feedback, guests and report – never editing */
  clientToken: string;
  createdAt: string;
  updatedAt: string;
  /** Increases on every change; used to detect two people editing at once */
  revision: number;
  /** Earlier versions of the draft (newest first) */
  history: Snapshot[];
  /** Comments / approvals left by the client on the preview link */
  feedback: FeedbackRecord[];
  /** Sales reps, tracked links and their options – live, not part of draft/publish */
  tracking: Tracking;
  /** SMS notification rules for attendance confirmations – live */
  notify: NotifySettings;
  /** Booth check-in (tickets + staff scanner) – live */
  checkin: CheckinSettings;
  /** Invitation, reminder and thank-you messages – live */
  outreach: Outreach;
  /** Increase with every change of the live settings above (edit-conflict detection) */
  liveRev: { tracking: number; notify: number; checkin: number; outreach: number };
  /** Who is responsible, deadline, stage, internal note */
  manage: Manage;
  /** Information the client sent for the design */
  brief: Brief;
  /** Member who created it ('' = admin password or edit link) */
  createdById: string;
  updatedBy: string;
  activity: Activity[];
  /** The version the client commented on last, to show what changed since */
  clientSeen: { at: string; revision: number; draft: InvitationConfig } | null;
}

export interface Snapshot {
  at: string;
  /** conflict: an edit that lost against someone else's save, kept for recovery */
  kind: 'auto' | 'publish' | 'before-restore' | 'conflict';
  revision: number;
  draft: InvitationConfig;
  /** Who made this version */
  by?: string;
}

/** A record without its history: all that guests, reps and booth staff ever need. */
export type LiveRecord = Omit<InvitationRecord, 'history'>;

export interface Rsvp {
  id: string;
  at: string;
  name: string;
  phone: string;
  org: string;
  /** YYYY-MM-DD or '' (not decided) */
  day: string;
  count: number;
  /** Name from a personal link (?to=...), if any */
  guest: string;
  lang: Lang;
  /** "no": can't come, or cancelled later (missing = attending) */
  status?: 'no';
  /** Entry of the guest list whose personal link was used */
  guestId?: string;
  /** Secret the guest changes their own answer with */
  key?: string;
  changedAt?: string;
  remindedAt?: string;
  thankedAt?: string;
  /** Attribution (multi-link tracking): link credited, its rep and channel, link actually used, UTM */
  link?: string;
  repId?: string;
  repName?: string;
  channel?: string;
  via?: string;
  referral?: boolean;
  utm?: string;
  /** Booth check-in */
  ticket?: string;
  checkedInAt?: string;
  checkedInBy?: string;
  visits?: number;
  walkIn?: boolean;
  /** Check-in operation that created this entry (walk-ins), for idempotent syncs */
  opId?: string;
  /** Latest check-in operations applied to this entry (same purpose) */
  opIds?: string[];
  /** Id the guest's browser gave this submission: a repeated request is recognised by it */
  rid?: string;
}

export const attending = (r: Rsvp) => r.status !== 'no';
