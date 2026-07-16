import { webSearchTool } from './webSearch'
import { getNewsTool } from './newsTool'
import { socialSentimentTool } from './socialTool'
import { getRatiosTool } from './ratiosTool'
import { fetchPageTool } from './fetchPage'
import { extractTableTool } from './extractTable'
import { analyzeUploadedFileTool } from './analyzeFile'
import { createChartTool } from './createChart'
import { simulateStockTool } from './simulateStock'
import { calculateTool } from './calculate'
import { getSettingsTool, updateSettingsTool, getHistoryTool, getPortfolioTool, manageHoldingTool } from './appIntegration'
import { runBenchmarkTool, runBacktestTool, manageAgentTool, marketQuoteTool, analyzeBacktestTool, strategyLoopTool } from './agentActions'
import type { AgentTool } from '../types'

export const allTools: AgentTool[] = [
  webSearchTool,
  getNewsTool,
  socialSentimentTool,
  getRatiosTool,
  fetchPageTool,
  extractTableTool,
  analyzeUploadedFileTool,
  createChartTool,
  simulateStockTool,
  calculateTool,
  getSettingsTool,
  updateSettingsTool,
  getHistoryTool,
  getPortfolioTool,
  manageHoldingTool,
  runBenchmarkTool,
  runBacktestTool,
  manageAgentTool,
  marketQuoteTool,
  analyzeBacktestTool,
  strategyLoopTool,
]

// Tools available for verification (lighter set)
export const verificationTools: AgentTool[] = [
  webSearchTool,
  fetchPageTool,
]

export function getToolByName(name: string): AgentTool | undefined {
  return allTools.find(t => t.name === name)
}

export function getToolDefinitions() {
  return allTools.map(tool => ({
    type: 'function' as const,
    function: {
      name: tool.name,
      description: tool.description,
      parameters: tool.parameters,
    }
  }))
}

export function getVerificationToolDefinitions() {
  return verificationTools.map(tool => ({
    type: 'function' as const,
    function: {
      name: tool.name,
      description: tool.description,
      parameters: tool.parameters,
    }
  }))
}
