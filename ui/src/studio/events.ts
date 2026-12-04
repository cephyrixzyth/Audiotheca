/** Notifies the workstation about actions waiting for it to become ready. */
export const STUDIO_COMMAND_EVENT = "audiotheca:studio-command";
const pending: string[] = [];

export function sendStudioCommand(action: string) {
  pending.push(action);
  window.dispatchEvent(new Event(STUDIO_COMMAND_EVENT));
}

export function takeStudioCommands() {
  return pending.splice(0);
}
