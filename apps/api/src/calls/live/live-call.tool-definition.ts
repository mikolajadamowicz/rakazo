import type { LiveCallTool } from "@rakazo/adapter-kit";

export const ASK_TOOL = "ask";
export const END_CALL_TOOL = "end_call";

export function liveCallTools(botName: string): LiveCallTool[] {
  return [
    {
      name: ASK_TOOL,
      description: `Pass the caller's question or request to ${botName} and get the answer to say back. Also use it to pass on the caller's answer to something ${botName} asked.`,
      parameters: {
        type: "object",
        properties: {
          request: {
            type: "string",
            description:
              "What the caller asked or answered, in their own words and language, with any detail from the call needed to understand it on its own.",
          },
        },
        required: ["request"],
        additionalProperties: false,
      },
    },
    {
      name: END_CALL_TOOL,
      description: "Hang up. Call it after saying goodbye, once the caller is done.",
      parameters: { type: "object", properties: {}, additionalProperties: false },
    },
  ];
}
