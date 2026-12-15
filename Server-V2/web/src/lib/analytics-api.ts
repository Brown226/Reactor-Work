import { api } from "@/lib/api"

const BASE = "/api/admin/v1/analytics"

export type AnalyticsDataSource = {
  id: string
  name: string
  kind: string
  host: string
  port: number
  database: string
  username: string
  sslMode: string
  status: string
  passwordSet: boolean
  lastCheckedAt?: string
  lastError?: string
  createdAt: string
  updatedAt: string
}

export type AnalyticsDataset = {
  id: string
  dataSourceId: string
  schema: string
  table: string
  label: string
  description: string
  timeField?: string
  grain?: string
  status: string
  createdAt: string
  updatedAt: string
}

export type AnalyticsField = {
  id: string
  datasetId: string
  column: string
  label: string
  role: string
  dataType: string
  unit?: string
  description?: string
  ordinal: number
}

export type AnalyticsMetric = {
  id: string
  datasetId: string
  name: string
  label: string
  expression: string
  aggregation: string
  unit?: string
  description?: string
  status: string
  createdAt: string
  updatedAt: string
}

export type AnalyticsDatasetDetail = {
  dataset: AnalyticsDataset
  fields: AnalyticsField[]
  metrics: AnalyticsMetric[]
}

export type AnalyticsSchemaColumn = {
  name: string
  type: string
  nullable: boolean
}

export type AnalyticsSchemaTable = {
  schema: string
  name: string
  columns: AnalyticsSchemaColumn[]
}

export type AnalyticsColumn = {
  name: string
  type: string
}

export type AnalyticsQueryResult = {
  queryId: string
  columns: AnalyticsColumn[]
  rows: unknown[][]
  truncated: boolean
  elapsedMs: number
  sql: string
  card?: unknown
}

export type AnalyticsPlan = {
  metrics: { name: string }[]
  dimensions?: { name: string }[]
  timeRange?: { field: string; start?: string; end?: string; grain?: string }
  limit?: number
}

export type AnalyticsRowRule = {
  id: string
  datasetId: string
  fieldId: string
  column: string
  subjectType: string
  subjectId: string
  operator: string
  values: string[]
  createdAt: string
  updatedAt: string
}

export type AnalyticsColumnRule = {
  id: string
  datasetId: string
  fieldId: string
  column: string
  label: string
  subjectType: string
  subjectId: string
  mask: string
  createdAt: string
  updatedAt: string
}

export type AnalyticsTrustedQuery = {
  id: string
  datasetId: string
  question: string
  plan: unknown
  expectedColumns: AnalyticsColumn[]
  expectedRows: unknown[][]
  status: string
  createdAt: string
  updatedAt: string
}

export type AnalyticsRegressionReport = {
  total: number
  passed: number
  failed: number
  items: {
    id: string
    question: string
    status: string
    error?: string
    rowCount: number
  }[]
}

type ItemsResponse<T> = { items?: T[] }

function path(id: string): string {
  return `${BASE}/${id}`
}

function jsonBody(body: unknown): RequestInit {
  return { method: "POST", body: JSON.stringify(body) }
}

export type AnalyticsFeedback = {
  id: string
  datasetId?: string
  queryId: string
  question: string
  expected: string
  note: string
  status: string
  createdBy?: string
  createdAt: string
  updatedAt: string
}

export type AnalyticsDiagnosis = {
  query: {
    id: string
    datasetId?: string
    question?: string
    sql: string
    status: string
    error?: string
    rowCount: number
    elapsedMs: number
    createdAt: string
    result?: {
      columns: AnalyticsColumn[]
      rows: unknown[][]
      truncated: boolean
    }
  }
  datasetLabel?: string
  hints: { code: string; level: string; message: string }[]
}

export type AnalyticsQueryDiff = {
  baseQueryId: string
  targetQueryId: string
  columnsAdded: string[]
  columnsRemoved: string[]
  rowCountBase: number
  rowCountTarget: number
  changedCells: number
  sample: { row: number; column: string; base: unknown; target: unknown }[]
  identical: boolean
}

export type AnalyticsDatasetReview = {
  datasetId: string
  status: string
  submittedAt?: string
  submittedBy?: string
  publishedAt?: string
  publishedBy?: string
  reviewNote?: string
}

export type AnalyticsDatasetVersion = {
  id: string
  datasetId: string
  version: number
  snapshot: AnalyticsDatasetDetail
  publishedBy?: string
  publishedAt: string
}

export type AnalyticsDriftColumn = {
  column: string
  label?: string
  modelType?: string
  databaseType?: string
}

export type AnalyticsDriftReport = {
  datasetId: string
  table: string
  tableExists: boolean
  missingInDatabase: AnalyticsDriftColumn[]
  missingInModel: AnalyticsSchemaColumn[]
  typeMismatch: AnalyticsDriftColumn[]
  checkedAt: string
}

export const analyticsApi = {
  async listDataSources(): Promise<AnalyticsDataSource[]> {
    const data = await api<ItemsResponse<AnalyticsDataSource>>(
      `${BASE}/data-sources`
    )
    return data.items ?? []
  },
  createDataSource(input: {
    name: string
    kind: string
    host: string
    port: number
    database: string
    username: string
    password: string
    sslMode: string
  }): Promise<AnalyticsDataSource> {
    return api<AnalyticsDataSource>(`${BASE}/data-sources`, jsonBody(input))
  },
  testDataSource(id: string): Promise<void> {
    return api<void>(`${path("data-sources")}/${id}/test`, { method: "POST" })
  },
  schema(id: string, schema: string): Promise<AnalyticsSchemaTable[]> {
    return api<{ items?: AnalyticsSchemaTable[] }>(
      `${BASE}/data-sources/${id}/schema?schema=${encodeURIComponent(schema)}`
    ).then((data) => data.items ?? [])
  },
  async listDatasets(dataSourceId: string): Promise<AnalyticsDataset[]> {
    const data = await api<ItemsResponse<AnalyticsDataset>>(
      `${BASE}/datasets?dataSourceId=${encodeURIComponent(dataSourceId)}`
    )
    return data.items ?? []
  },
  createDataset(input: {
    dataSourceId: string
    schema: string
    table: string
    label?: string
  }): Promise<{ dataset: AnalyticsDataset; fields: AnalyticsField[] }> {
    return api(`${BASE}/datasets`, jsonBody(input))
  },
  getDataset(id: string): Promise<AnalyticsDatasetDetail> {
    return api<AnalyticsDatasetDetail>(`${BASE}/datasets/${id}`)
  },
  updateDataset(
    id: string,
    patch: Partial<
      Pick<
        AnalyticsDataset,
        "label" | "description" | "timeField" | "grain" | "status"
      >
    >
  ): Promise<AnalyticsDataset> {
    return api<AnalyticsDataset>(`${BASE}/datasets/${id}`, {
      method: "PATCH",
      body: JSON.stringify(patch),
    })
  },
  updateField(
    id: string,
    patch: Partial<
      Pick<AnalyticsField, "label" | "role" | "unit" | "description">
    >
  ): Promise<AnalyticsField> {
    return api<AnalyticsField>(`${BASE}/fields/${id}`, {
      method: "PATCH",
      body: JSON.stringify(patch),
    })
  },
  createMetric(
    datasetId: string,
    input: {
      name: string
      label: string
      expression: string
      aggregation: string
      unit?: string
      description?: string
    }
  ): Promise<AnalyticsMetric> {
    return api<AnalyticsMetric>(
      `${BASE}/datasets/${datasetId}/metrics`,
      jsonBody(input)
    )
  },
  updateMetric(
    id: string,
    input: {
      name: string
      label: string
      expression: string
      aggregation: string
      unit?: string
      description?: string
      status?: string
    }
  ): Promise<AnalyticsMetric> {
    return api<AnalyticsMetric>(`${BASE}/metrics/${id}`, {
      method: "PATCH",
      body: JSON.stringify(input),
    })
  },
  deleteMetric(id: string): Promise<void> {
    return api<void>(`${BASE}/metrics/${id}`, { method: "DELETE" })
  },
  runPlan(input: {
    dataSourceId: string
    datasetId: string
    question?: string
    plan: AnalyticsPlan
  }): Promise<AnalyticsQueryResult> {
    return api<AnalyticsQueryResult>(`${BASE}/plan`, jsonBody(input))
  },
  ask(input: {
    dataSourceId?: string
    datasetId?: string
    question: string
    modelId?: string
  }): Promise<AnalyticsQueryResult> {
    return api<AnalyticsQueryResult>(`${BASE}/ask`, jsonBody(input))
  },
  submitDataset(id: string): Promise<AnalyticsDatasetReview> {
    return api<AnalyticsDatasetReview>(`${BASE}/datasets/${id}/submit`, {
      method: "POST",
    })
  },
  approveDataset(
    id: string,
    note: string
  ): Promise<{
    version: AnalyticsDatasetVersion
    review: AnalyticsDatasetReview
  }> {
    return api<{
      version: AnalyticsDatasetVersion
      review: AnalyticsDatasetReview
    }>(`${BASE}/datasets/${id}/approve`, {
      ...jsonBody({ note }),
    })
  },
  rejectDataset(id: string, note: string): Promise<AnalyticsDatasetReview> {
    return api<AnalyticsDatasetReview>(`${BASE}/datasets/${id}/reject`, {
      ...jsonBody({ note }),
    })
  },
  unpublishDataset(id: string): Promise<AnalyticsDatasetReview> {
    return api<AnalyticsDatasetReview>(`${BASE}/datasets/${id}/unpublish`, {
      method: "POST",
    })
  },
  getDatasetReview(id: string): Promise<AnalyticsDatasetReview> {
    return api<AnalyticsDatasetReview>(`${BASE}/datasets/${id}/review`)
  },
  async listDatasetVersions(id: string): Promise<AnalyticsDatasetVersion[]> {
    const data = await api<ItemsResponse<AnalyticsDatasetVersion>>(
      `${BASE}/datasets/${id}/versions`
    )
    return data.items ?? []
  },
  checkDatasetDrift(id: string): Promise<AnalyticsDriftReport> {
    return api<AnalyticsDriftReport>(`${BASE}/datasets/${id}/drift`)
  },
  async listRowRules(datasetId: string): Promise<AnalyticsRowRule[]> {
    const data = await api<ItemsResponse<AnalyticsRowRule>>(
      `${BASE}/datasets/${datasetId}/row-rules`
    )
    return data.items ?? []
  },
  createRowRule(
    datasetId: string,
    input: {
      fieldId: string
      subjectType: string
      subjectId: string
      operator: string
      values: string[]
    }
  ): Promise<AnalyticsRowRule> {
    return api<AnalyticsRowRule>(
      `${BASE}/datasets/${datasetId}/row-rules`,
      jsonBody(input)
    )
  },
  deleteRowRule(id: string): Promise<void> {
    return api<void>(`${BASE}/row-rules/${id}`, { method: "DELETE" })
  },
  async listColumnRules(datasetId: string): Promise<AnalyticsColumnRule[]> {
    const data = await api<ItemsResponse<AnalyticsColumnRule>>(
      `${BASE}/datasets/${datasetId}/column-rules`
    )
    return data.items ?? []
  },
  createColumnRule(
    datasetId: string,
    input: {
      fieldId: string
      subjectType: string
      subjectId: string
      mask: string
    }
  ): Promise<AnalyticsColumnRule> {
    return api<AnalyticsColumnRule>(
      `${BASE}/datasets/${datasetId}/column-rules`,
      jsonBody(input)
    )
  },
  deleteColumnRule(id: string): Promise<void> {
    return api<void>(`${BASE}/column-rules/${id}`, { method: "DELETE" })
  },
  async listTrustedQueries(
    datasetId: string
  ): Promise<AnalyticsTrustedQuery[]> {
    const data = await api<ItemsResponse<AnalyticsTrustedQuery>>(
      `${BASE}/datasets/${datasetId}/trusted-queries`
    )
    return data.items ?? []
  },
  createTrustedQuery(
    datasetId: string,
    input: { queryId: string; question?: string }
  ): Promise<AnalyticsTrustedQuery> {
    return api<AnalyticsTrustedQuery>(
      `${BASE}/datasets/${datasetId}/trusted-queries`,
      jsonBody(input)
    )
  },
  updateTrustedQuery(
    id: string,
    status: string
  ): Promise<AnalyticsTrustedQuery> {
    return api<AnalyticsTrustedQuery>(`${BASE}/trusted-queries/${id}`, {
      method: "PATCH",
      body: JSON.stringify({ status }),
    })
  },
  deleteTrustedQuery(id: string): Promise<void> {
    return api<void>(`${BASE}/trusted-queries/${id}`, { method: "DELETE" })
  },
  runRegression(datasetId: string): Promise<AnalyticsRegressionReport> {
    return api<AnalyticsRegressionReport>(
      `${BASE}/datasets/${datasetId}/regression`,
      { method: "POST" }
    )
  },
  submitFeedback(
    queryId: string,
    input: { expected?: string; note?: string }
  ): Promise<AnalyticsFeedback> {
    return api<AnalyticsFeedback>(`${BASE}/queries/${queryId}/feedback`, {
      method: "POST",
      body: JSON.stringify(input),
    })
  },
  listFeedback(
    datasetId: string,
    status?: string
  ): Promise<AnalyticsFeedback[]> {
    const query = status ? `?status=${encodeURIComponent(status)}` : ""
    return api<ItemsResponse<AnalyticsFeedback>>(
      `${BASE}/datasets/${datasetId}/feedback${query}`
    ).then((data) => data.items ?? [])
  },
  updateFeedback(id: string, status: string): Promise<AnalyticsFeedback> {
    return api<AnalyticsFeedback>(`${BASE}/feedback/${id}`, {
      method: "PATCH",
      body: JSON.stringify({ status }),
    })
  },
  diagnoseQuery(queryId: string): Promise<AnalyticsDiagnosis> {
    return api<AnalyticsDiagnosis>(`${BASE}/queries/${queryId}/diagnosis`)
  },
  diffQueries(queryId: string, against: string): Promise<AnalyticsQueryDiff> {
    return api<AnalyticsQueryDiff>(
      `${BASE}/queries/${queryId}/diff?against=${encodeURIComponent(against)}`
    )
  },
}
