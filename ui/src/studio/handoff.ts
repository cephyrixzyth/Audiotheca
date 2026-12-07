/**
 * Files handed to Studio from elsewhere in the app (a DJ mix recording), picked
 * up when Studio next opens or straight away when it is already open.
 */
export const STUDIO_HANDOFF_EVENT = "audiotheca:studio-handoff";
const queue: File[] = [];

export function sendToStudio(files: File[]) {
  queue.push(...files);
  window.dispatchEvent(new Event(STUDIO_HANDOFF_EVENT));
}
export function takeHandoff(): File[] {
  return queue.splice(0);
}
