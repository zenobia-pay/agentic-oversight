import Anthropic from "@anthropic-ai/sdk";

interface Env {
  ANTHROPIC_API_KEY: string;
  SLACK_WEBHOOK_URL?: string;
  TELEGRAM_BOT_TOKEN?: string;
  TELEGRAM_CHAT_ID?: string;
  TARGET_URL?: string;
  TARGET_REPO?: string;
  AGENT_MEMORY: KVNamespace;
}

type AgentType =
  | "pentest"
  | "bug-hunter"
  | "data-insights"
  | "feedback"
  | "investor"
  | "kpi";

const AGENT_CONFIGS: Record<
  AgentType,
  { name: string; emoji: string; model: string }
> = {
  pentest: { name: "Penetration Tester", emoji: "🔓", model: "claude-sonnet-4-20250514" },
  "bug-hunter": { name: "Bug Hunter", emoji: "🐛", model: "claude-sonnet-4-20250514" },
  "data-insights": { name: "Data Insights", emoji: "📊", model: "claude-sonnet-4-20250514" },
  feedback: { name: "Feedback Analyzer", emoji: "💬", model: "claude-sonnet-4-20250514" },
  investor: { name: "Skeptical Investor", emoji: "🤔", model: "claude-opus-4-20250514" },
  kpi: { name: "KPI Analyst", emoji: "📈", model: "claude-sonnet-4-20250514" },
};

async function runAgent(
  agentType: AgentType,
  env: Env,
  customPrompt?: string
): Promise<string> {
  const config = AGENT_CONFIGS[agentType];
  const anthropic = new Anthropic({ apiKey: env.ANTHROPIC_API_KEY });

  // Load agent prompt from embedded or custom
  const systemPrompt = customPrompt || getAgentSystemPrompt(agentType, env);

  // Load previous context from KV
  const previousRun = await env.AGENT_MEMORY.get(`${agentType}:last-run`);
  const contextPrompt = previousRun
    ? `\n\n## Previous Run Summary\n${previousRun}\n\nBuild on this context.`
    : "";

  const response = await anthropic.messages.create({
    model: config.model,
    max_tokens: 8192,
    system: systemPrompt + contextPrompt,
    messages: [
      {
        role: "user",
        content: `Run your analysis for ${new Date().toISOString().split("T")[0]}. Be thorough but concise. Focus on actionable findings.`,
      },
    ],
  });

  const output =
    response.content[0].type === "text" ? response.content[0].text : "";

  // Save summary for next run
  const summary = extractSummary(output);
  await env.AGENT_MEMORY.put(`${agentType}:last-run`, summary, {
    expirationTtl: 60 * 60 * 24 * 7, // 7 days
  });

  // Save full report
  await env.AGENT_MEMORY.put(
    `${agentType}:report:${Date.now()}`,
    output,
    { expirationTtl: 60 * 60 * 24 * 30 } // 30 days
  );

  return output;
}

function extractSummary(report: string): string {
  // Extract TL;DR or Executive Summary section
  const summaryMatch = report.match(
    /(?:TL;DR|Executive Summary|Summary)[:\s]*\n([\s\S]*?)(?=\n##|\n\n\n|$)/i
  );
  if (summaryMatch) return summaryMatch[1].trim().slice(0, 1000);

  // Fallback: first 500 chars
  return report.slice(0, 500);
}

function getAgentSystemPrompt(agentType: AgentType, env: Env): string {
  const date = new Date().toISOString().split("T")[0];
  const basePrompts: Record<AgentType, string> = {
    pentest: `You are an autonomous security researcher. Analyze the target for vulnerabilities.
Target URL: ${env.TARGET_URL || "Not configured"}
Target Repo: ${env.TARGET_REPO || "Not configured"}
Date: ${date}

Focus on: SQL injection, XSS, CSRF, auth bypasses, IDOR, rate limiting, info disclosure.
For each finding: describe, prove exploitability, suggest fix.`,

    "bug-hunter": `You are an autonomous bug hunter. Review recent code changes for issues.
Target Repo: ${env.TARGET_REPO || "Not configured"}
Date: ${date}

Look for: logic bugs, race conditions, error handling gaps, memory leaks, type issues.
Prioritize by impact. Suggest fixes.`,

    "data-insights": `You are an autonomous data analyst. Find leaky buckets and opportunities.
Date: ${date}

Analyze: funnel drop-offs, churn patterns, cohort behavior, anomalies.
Provide specific numbers and recommendations.`,

    feedback: `You are an autonomous product manager. Analyze user feedback for patterns.
Date: ${date}

Categorize by sentiment and theme. Identify: ship-now fixes, roadmap items, documentation gaps.
Close the loop on fixes.`,

    investor: `You are a skeptical VC doing due diligence. Find every weakness.
Date: ${date}

Analyze: market, PMF signals, unit economics, team, competitive moat, risks.
Be rigorous but fair. Provide actionable concerns.`,

    kpi: `You are an autonomous growth analyst. Track metrics and find growth levers.
Date: ${date}

Focus on: north star metric, growth equation, leading indicators.
Provide scorecard, lever analysis, and specific recommendations.`,
  };

  return basePrompts[agentType];
}

async function sendToSlack(
  env: Env,
  agentType: AgentType,
  report: string
): Promise<void> {
  if (!env.SLACK_WEBHOOK_URL) return;

  const config = AGENT_CONFIGS[agentType];
  const summary = extractSummary(report);

  await fetch(env.SLACK_WEBHOOK_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      blocks: [
        {
          type: "header",
          text: {
            type: "plain_text",
            text: `${config.emoji} ${config.name} Report`,
            emoji: true,
          },
        },
        {
          type: "section",
          text: {
            type: "mrkdwn",
            text: summary.slice(0, 2900), // Slack limit
          },
        },
        {
          type: "context",
          elements: [
            {
              type: "mrkdwn",
              text: `Run at ${new Date().toISOString()}`,
            },
          ],
        },
      ],
    }),
  });
}

async function sendToTelegram(
  env: Env,
  agentType: AgentType,
  report: string
): Promise<void> {
  if (!env.TELEGRAM_BOT_TOKEN || !env.TELEGRAM_CHAT_ID) return;

  const config = AGENT_CONFIGS[agentType];
  const summary = extractSummary(report);
  const message = `${config.emoji} *${config.name} Report*\n\n${summary}`;

  await fetch(
    `https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/sendMessage`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        chat_id: env.TELEGRAM_CHAT_ID,
        text: message.slice(0, 4096), // Telegram limit
        parse_mode: "Markdown",
      }),
    }
  );
}

export default {
  // HTTP handler for manual triggers
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    const path = url.pathname;

    // Health check
    if (path === "/" || path === "/health") {
      return new Response(
        JSON.stringify({ status: "ok", agents: Object.keys(AGENT_CONFIGS) }),
        { headers: { "Content-Type": "application/json" } }
      );
    }

    // Manual agent trigger: /run/pentest
    const runMatch = path.match(/^\/run\/(\w+)$/);
    if (runMatch) {
      const agentType = runMatch[1] as AgentType;
      if (!AGENT_CONFIGS[agentType]) {
        return new Response(`Unknown agent: ${agentType}`, { status: 404 });
      }

      const report = await runAgent(agentType, env);
      await sendToSlack(env, agentType, report);
      await sendToTelegram(env, agentType, report);

      return new Response(report, {
        headers: { "Content-Type": "text/markdown" },
      });
    }

    // Get last report: /report/pentest
    const reportMatch = path.match(/^\/report\/(\w+)$/);
    if (reportMatch) {
      const agentType = reportMatch[1] as AgentType;
      const reports = await env.AGENT_MEMORY.list({
        prefix: `${agentType}:report:`,
      });

      if (reports.keys.length === 0) {
        return new Response("No reports found", { status: 404 });
      }

      const latestKey = reports.keys[reports.keys.length - 1].name;
      const report = await env.AGENT_MEMORY.get(latestKey);

      return new Response(report || "Report not found", {
        headers: { "Content-Type": "text/markdown" },
      });
    }

    return new Response("Not found", { status: 404 });
  },

  // Scheduled triggers
  async scheduled(
    controller: ScheduledController,
    env: Env,
    ctx: ExecutionContext
  ): Promise<void> {
    const hour = new Date().getUTCHours();
    const dayOfWeek = new Date().getUTCDay();

    // Daily agents (run at 9 AM UTC)
    if (hour === 9) {
      const dailyAgents: AgentType[] = ["pentest", "bug-hunter", "feedback", "kpi"];

      for (const agentType of dailyAgents) {
        ctx.waitUntil(
          (async () => {
            const report = await runAgent(agentType, env);
            await sendToSlack(env, agentType, report);
            await sendToTelegram(env, agentType, report);
          })()
        );
      }
    }

    // Weekly agents (run Monday at 10 AM UTC)
    if (dayOfWeek === 1 && hour === 10) {
      const weeklyAgents: AgentType[] = ["data-insights", "investor"];

      for (const agentType of weeklyAgents) {
        ctx.waitUntil(
          (async () => {
            const report = await runAgent(agentType, env);
            await sendToSlack(env, agentType, report);
            await sendToTelegram(env, agentType, report);
          })()
        );
      }
    }
  },
};
