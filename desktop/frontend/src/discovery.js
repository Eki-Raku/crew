const labels = {
  detected: '已发现',
  not_found: '未找到',
  unavailable: '不可用',
  not_applicable: '不适用',
  unknown: '未知',
}

export function statusText(app) {
  if (app.kind === 'hosted' && app.status === 'not_applicable')
    return '托管服务'
  return labels[app.status] ?? labels.unknown
}

export async function scanApplications(bridge) {
  if (typeof bridge?.ScanApplications !== 'function')
    throw new Error('当前视图未连接桌面发现服务。请从 Crew 桌面窗口打开。')
  const apps = await bridge.ScanApplications()
  if (!Array.isArray(apps)) throw new Error('发现服务未返回有效清单。')
  return apps
}
