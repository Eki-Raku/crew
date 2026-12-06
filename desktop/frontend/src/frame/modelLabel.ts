/** 员工模型的显示名：未设模型时显示渠道默认模型（已知则带出实际模型名），不显示「未知模型」 */
export function modelLabel(
  model?: string | null,
  channel?: { default_model?: string; defaultModel?: string } | null,
): string {
  if (model) return model
  const fallback = channel?.default_model || channel?.defaultModel
  return fallback ? `${fallback}（渠道默认）` : '渠道默认模型'
}
