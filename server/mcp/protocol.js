// Storymaps.io — AGPL-3.0 — see LICENCE for details
// The MCP server: lets an AI chat read and change story maps through tools, at /mcp.
// It speaks the Model Context Protocol over Streamable HTTP, with no sessions and no streams: each
// POST holds one JSON-RPC message and gets one JSON answer. Story maps are public by link, so
// there is no sign-in. The tools are in tools.js, and the changes they make to a map in edits.js.

import { TOOLS, INSTRUCTIONS, mapIdOf, projectIdOf, NO_MAP, NO_PROJECT, limitSaid } from './tools.js';

// The newest protocol version this server speaks comes first. A chat that asks for one in the
// list gets it; any other gets the newest.
export const PROTOCOL_VERSIONS = ['2025-06-18', '2025-03-26', '2024-11-05'];

// A list of messages in one POST is kept short, and the route counts each one against the rate
// limit, so a list is never a way to make more calls than single requests allow. Without that,
// one request could hold thousands of guesses at story map IDs.
export const MAX_BATCH = 10;

// What a chat shows about this server on the page for the connector
export const SERVER_DESCRIPTION = 'Make, read and change user story maps on Storymaps.io from a chat. A story map is reached by its link, with no sign-in.';

const problem = (value) => ({ content: [{ type: 'text', text: value }], isError: true });

const rpcResult = (id, result) => ({ jsonrpc: '2.0', id, result });
const rpcError = (id, code, message) => ({ jsonrpc: '2.0', id: id ?? null, error: { code, message } });

// How a story map or project is written in the access log: the ID of a story map as it is,
// and a project as p/<id>, the way it reads in a link
export const placeLabel = ({ map, project } = {}) => (map ? map : (project ? `p/${project}` : ''));

// Answers one JSON-RPC message. A notification, which has no id, gets null: nothing to send back.
// For the access log, called is told the name of each tool that is called, and seen is told each
// story map or project the call names or makes.
export const answerMessage = async (ctx, message, { host, site = `https://${host || 'storymaps.io'}`, version = '0.0.0', tools = TOOLS, req, called, seen } = {}) => {
  if (!message || typeof message !== 'object' || Array.isArray(message) || message.jsonrpc !== '2.0') return rpcError(null, -32600, 'Invalid request');
  // An answer from the chat to something this server asked. It never asks, so there is nothing to do.
  if (typeof message.method !== 'string') return null;
  const { id, method, params } = message;
  if (id === undefined || id === null) return null;

  if (method === 'initialize') {
    const asked = params?.protocolVersion;
    if (req) ctx.mcpAnalytics?.connect(host, params?.clientInfo?.name);
    return rpcResult(id, {
      protocolVersion: PROTOCOL_VERSIONS.includes(asked) ? asked : PROTOCOL_VERSIONS[0],
      capabilities: { tools: {} },
      // The description, website and icons are from the 2025-11-25 protocol. A chat on an older
      // version ignores them, and one that shows a page for the connector has something to show.
      serverInfo: {
        name: 'storymaps',
        title: 'Storymaps.io',
        version,
        description: SERVER_DESCRIPTION,
        websiteUrl: site,
        icons: [
          { src: `${site}/apple-touch-icon.png`, mimeType: 'image/png', sizes: ['180x180'] },
          { src: `${site}/favicon-32x32.png`, mimeType: 'image/png', sizes: ['32x32'] },
          { src: `${site}/favicon.svg`, mimeType: 'image/svg+xml', sizes: ['any'] },
        ],
      },
      instructions: INSTRUCTIONS,
    });
  }
  if (method === 'ping') return rpcResult(id, {});
  if (method === 'tools/list') {
    return rpcResult(id, { tools: tools.map(({ run, ...tool }) => tool) });
  }
  if (method === 'tools/call') {
    const tool = tools.find(t => t.name === params?.name);
    if (!tool) return rpcError(id, -32602, `Unknown tool: ${params?.name}`);
    // Only the name of a tool there is, never one the caller made up
    called?.(tool.name);
    try {
      const args = params?.arguments && typeof params.arguments === 'object' && !Array.isArray(params.arguments) ? params.arguments : {};
      // Reads and changes are counted for each story map, whoever they come from
      const mapId = req && ctx.mcpLimits && mapIdOf(args.map);
      // The story map a call names, or else the project, goes with its count
      const where = mapIdOf(args.map) ? { map: mapIdOf(args.map) } : (projectIdOf(args.project) ? { project: projectIdOf(args.project) } : undefined);
      // Noted before anything is done, so a call that is refused or fails shows in the log too
      if (where) seen?.(where);
      // An argument the tool does not have would be ignored, and the chat would think it had been
      // used. So it is refused, naming it and what the tool does take, before anything is done.
      const known = Object.keys(tool.inputSchema?.properties || {});
      const unknown = Object.keys(args).filter(key => !known.includes(key));
      if (unknown.length) {
        if (req) ctx.mcpAnalytics?.call(host, tool.name, false, where);
        const named = unknown.map(key => `"${key}"`).join(', ');
        return rpcResult(id, problem(`${tool.name} does not take ${named}. ${known.length ? `It takes: ${known.join(', ')}.` : 'It takes nothing.'} Nothing was done.`));
      }
      const hit = mapId && (tool.annotations?.readOnlyHint ? ctx.mcpLimits.read(mapId) : ctx.mcpLimits.change(mapId));
      if (hit) {
        ctx.mcpAnalytics?.call(host, tool.name, false, where);
        return rpcResult(id, problem(limitSaid(hit)));
      }
      // A tool that makes a story map or project says so with made, as its ID is not in the call
      const result = await tool.run(ctx, args, { host, site, req, made: seen });
      if (req) ctx.mcpAnalytics?.call(host, tool.name, !result?.isError, where);
      // A story map or project that is not there counts towards the limit on failed lookups
      if (req && ctx.mcpLimits && result?.isError && [NO_MAP, NO_PROJECT].includes(result.content?.[0]?.text)) ctx.mcpLimits.miss(req);
      return rpcResult(id, result);
    } catch (err) {
      console.error(`MCP tool ${tool.name} error:`, err);
      if (req) ctx.mcpAnalytics?.call(host, tool.name, false, where);
      return rpcResult(id, problem('Something went wrong on the server. Try again.'));
    }
  }
  return rpcError(id, -32601, `Method not found: ${method}`);
};

// Answers the body of one POST: a single message, or a list of them from an older chat.
// Gives null when nothing needs sending back, which the route answers with 202.
export const answerBody = async (ctx, body, options) => {
  if (Array.isArray(body)) {
    if (!body.length) return rpcError(null, -32600, 'Invalid request');
    if (body.length > MAX_BATCH) return rpcError(null, -32600, `Send up to ${MAX_BATCH} messages at a time`);
    const answers = (await Promise.all(body.map(message => answerMessage(ctx, message, options)))).filter(Boolean);
    return answers.length ? answers : null;
  }
  return answerMessage(ctx, body, options);
};
