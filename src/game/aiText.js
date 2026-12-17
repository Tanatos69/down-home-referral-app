import { AI_RULES, AI_UI } from '../../shared/ai.config.js'

// The words of the AI screens: what a running job says, what a refusal means, how an id is written.
// Plain functions, no React. (The wording avoids "own" and "copyright": a design is "Yours · one of a kind".)

// The statuses of a job that is not over, in order.
export const RUNNING_STATUSES = AI_UI.stages.map((stage) => stage.status)
export const isRunning = (job) => Boolean(job) && RUNNING_STATUSES.includes(job.status)

// What a running job tells the member, and how far along it is (0 to 1, for a bar that is only decoration).
export const stageText = (status) => AI_UI.stages.find((stage) => stage.status === status)?.text ?? AI_UI.stages[0].text
export const stageShare = (status) => {
  const at = RUNNING_STATUSES.indexOf(status)
  return (at === -1 ? 0 : at + 1) / RUNNING_STATUSES.length
}

// "DH-COTTAGE-PATH-000123" -> "#000123": the short form the design panel shows.
export const shortId = (publicId) => `#${String(publicId ?? '').split('-').at(-1)}`

// What a failed job says. A free retry charged nothing, so nothing comes back.
export const failedText = (job) =>
  job?.paid === false
    ? 'Something went wrong with the free retry.'
    : `Something went wrong, your ${AI_RULES.pricePoints} pts are back.`

const endsLikeASentence = (text) => /[.!?]$/.test(text)

// A friendly sentence for a refused or failed "Create" (or free retry) request.
export function aiErrorText(error) {
  switch (error?.code) {
    case 'DAILY_LIMIT':
      return `You have made today's ${AI_RULES.paidJobsPerUserPerDay} designs. Come back tomorrow for more.`
    case 'STUDIO_RESTING':
      return 'The studio is resting for today. Please come back tomorrow.'
    case 'INSUFFICIENT_POINTS':
      return `You need ${AI_RULES.pricePoints} available points for a new design.`
    case 'NOT_ALLOWED':
      // The server's own words say which rule it was (locked spot, Estate Court, retry used).
      if (error.error && endsLikeASentence(error.error)) return error.error
      return error.error ? `${error.error}.` : 'A new design is not possible here right now.'
    case 'BAD_CHIP':
      return 'Choose at least one idea.'
    case 'JOB_ACTIVE':
      return 'A design is already being painted. Here is how it is going.'
    case 'NETWORK':
      return 'We could not reach the server. Please try again.'
    default:
      return 'That did not work. Please try again.'
  }
}
