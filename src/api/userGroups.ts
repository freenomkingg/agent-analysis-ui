import { jsonRequest, requestJson } from './http'

export type UserGroupMatch = {
  id: number
  name: string
  description: string
  realtimeFlag: number
  totalNum: number
}

export type UserGroupEnvironmentResult = {
  environment: 'sit' | 'uat'
  status: 'ok' | 'partial' | 'error'
  catalogCount: number
  checkedCount: number
  matchedCount: number
  unmatchedCount: number
  failedCount: number
  matched: UserGroupMatch[]
  elapsedMs: number
  error?: string
}

export type UserGroupValidationResult = {
  userId: string
  checkedAt: string
  elapsedMs: number
  environments: UserGroupEnvironmentResult[]
}

export function validateUserGroups(userId: string): Promise<UserGroupValidationResult> {
  return requestJson<UserGroupValidationResult>(
    '/api/user-groups/validate',
    {
      ...jsonRequest({ userId, environments: ['sit', 'uat'] }),
      action: '用户分群校验'
    }
  )
}
