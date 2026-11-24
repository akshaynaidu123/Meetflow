export function filterMeetings(meetings, search = "", filter = "all") {
  const query = String(search ?? "").trim().toLowerCase();
  const items = Array.isArray(meetings) ? meetings : [];

  return items.filter(meeting => {
    const scheduled = Boolean(meeting.scheduled_at);
    const matchesFilter = filter === "scheduled" ? scheduled : filter === "instant" ? !scheduled : true;
    const searchable = [meeting.title, meeting.description, meeting.code]
      .map(value => String(value ?? ""))
      .join(" ")
      .toLowerCase();
    return matchesFilter && searchable.includes(query);
  });
}
