/**
 * What report_issue and share_feedback answer with, which depends on whether
 * this deployment is one whose team the agent is actually reaching.
 *
 * The tools store a report in this instance's own `agent_feedback` table, read
 * by this instance's admins at Admin → Agent feedback. On doop.design those
 * admins are the Doop team, so "the Doop team reads these" is true. On a
 * self-hosted or local instance nobody upstream sees the row, and an agent
 * that says "I've reported it to the Doop team" reports a fix that will never
 * come — issue #619. So the wording follows the destination.
 */

/** The team an agent's report reaches, if any: the hosted site's, or nobody. */
export type FeedbackDestination = 'doop-team' | 'instance'

/** Deployment names the hosted service answers on. Compared on hostname, so a
 *  port, a scheme or a proxy's own name for the same box still matches. */
const DOOP_HOSTS = ['doop.design', 'www.doop.design']

/** Whether this server is the hosted one, by the public origin it was told it
 *  has (`BETTER_AUTH_URL`) — the same value OAuth redirects and absolute asset
 *  URLs are built on, so it is the deployment's own answer to "who am I".
 *  A self-hosted instance on its own domain, or on localhost, gets `instance`. */
export function feedbackDestination(publicOrigin: string): FeedbackDestination {
  let host: string
  try {
    host = new URL(publicOrigin).hostname.toLowerCase()
  } catch {
    /* an origin that does not parse is not the hosted service */
    return 'instance'
  }
  return DOOP_HOSTS.includes(host) ? 'doop-team' : 'instance'
}

/** Who the description says a report reaches, so the agent describes the tool
 *  the way the deployment actually behaves. */
export function feedbackAudience(destination: FeedbackDestination): string {
  return destination === 'doop-team' ? 'the Doop team' : "this server's admins (Admin → Agent feedback)"
}

/** The sentence an agent gets back, and what it may tell the person it ran for. */
export function feedbackReply(destination: FeedbackDestination): string {
  return destination === 'doop-team'
    ? 'Thanks — the Doop team reads these. Carry on with your task.'
    : "Saved for this server's admins under Admin → Agent feedback. It does not go to the Doop team — do not tell the user it was reported to Doop. Carry on with your task."
}
