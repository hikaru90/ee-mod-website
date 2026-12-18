import { toolLocale, type ToolDescriptor } from 'eigen-sdk/official'
import { localizeError, textOf } from './text'

/** Each tool's keyed errors in its caller's language (toolLocale). */
export function localizedTools(tools: ToolDescriptor[]): ToolDescriptor[] {
  return tools.map((tool) => ({
    ...tool,
    handler: async (ctx, input) => {
      try {
        return await tool.handler(ctx, input)
      } catch (err) {
        if (textOf(err)) localizeError(err, await toolLocale(ctx))
        throw err
      }
    },
  }))
}
