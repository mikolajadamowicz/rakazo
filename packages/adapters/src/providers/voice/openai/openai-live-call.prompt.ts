/** The instruction that makes the model open the call with the line the bot wrote. */
export function liveCallOpeningInstruction(opening: string): string {
  return `Open the call by saying this to the caller, and nothing else: ${opening}`;
}
