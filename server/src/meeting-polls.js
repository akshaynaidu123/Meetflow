export function normalizePollInput(body) {
  const question = typeof body?.question === "string" ? body.question.trim() : "";
  const rawOptions = Array.isArray(body?.options) ? body.options : [];
  const options = rawOptions.map(option => typeof option === "string" ? option.trim() : "");
  if (!question || question.length > 200) return { error: "Poll question must be between 1 and 200 characters." };
  if (options.length < 2 || options.length > 8 || options.some(option => !option || option.length > 100)) {
    return { error: "A poll needs 2 to 8 non-empty options of no more than 100 characters each." };
  }
  const uniqueOptions = new Set(options.map(option => option.toLocaleLowerCase()));
  if (uniqueOptions.size !== options.length) return { error: "Poll options must be unique." };
  return { poll: { question, options: options.map(text => ({ text, voters: [] })) } };
}

export function isMeetingHost(meetingOwnerId, authenticatedUserId) {
  return String(meetingOwnerId) === String(authenticatedUserId);
}

export function pollDto(poll, userId) {
  const user = String(userId);
  const options = (poll.options || []).map(option => ({
    text: option.text,
    votes: option.voters?.length || 0
  }));
  return {
    id: String(poll._id),
    question: poll.question,
    options,
    active: Boolean(poll.active),
    hasVoted: (poll.voters || []).some(voter => String(voter) === user),
    createdAt: poll.created_at
  };
}
