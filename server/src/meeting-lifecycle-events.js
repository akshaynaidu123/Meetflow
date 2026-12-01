import { EventEmitter } from "node:events";

const events = new EventEmitter();

export function onMeetingEnded(listener) {
  events.on("meeting-ended", listener);
  return () => events.off("meeting-ended", listener);
}

export function publishMeetingEnded(event) {
  events.emit("meeting-ended", Object.freeze({ ...event }));
}

