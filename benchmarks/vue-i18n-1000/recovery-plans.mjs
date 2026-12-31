// Only for examples/vue-i18n-translation-lab, where mutations are local fixtures.
// Print plain TriggerPlan JSON. No driver, project edits or network access.
import { readFileSync } from 'node:fs'

const plans = []
const isolatedMessages = []
const label = key => {
  const [name, ...fields] = key.split('.')
  const url = new URL(`../../examples/vue-i18n-translation-lab/src/locales/zh-cn/${name}.json`, import.meta.url)
  return fields.reduce((node, field) => node[field], JSON.parse(readFileSync(url, 'utf8')))
}
const css = value => ({ kind: 'css', value })
const text = value => ({ kind: 'text', value, exact: true })
const control = (type, locator, extra = {}) => ({
  type, locator: typeof locator === 'string' ? { kind: 'testId', value: locator } : locator, timeoutMs: 2500, ...extra,
})
const click = locator => control('click', locator)
const first = value => click({ kind: 'testId', value, index: 0 })
const choose = key => click(text(label(key)))
const fill = (locator, value) => control('fill', locator, { value })
const select = (locator, value) => control('select', locator, { value })
const until = (locator, state = 'visible') => control('waitForLocator', locator, { state })
const waitForKey = (key, timeoutMs = 2000) => ({ type: 'waitForKey', key, timeoutMs })
const stage = (id, mocks = []) => ({ type: 'stage', id, mocks })
const settle = milliseconds => ({ type: 'wait', milliseconds })
const extend = (fromMs, toMs) => ({ type: 'extendTimer', fromMs, toMs })
const capture = { type: 'capture' }
const observe = key => [waitForKey(key), capture]

function makePlan(targetKey, ...steps) {
  const [view] = targetKey.split('.')
  const route = { requestLab: '/request-lab', common: '/notifications' }[view] ?? '/' + view
  if (steps[0]?.type !== 'stage') steps.unshift(stage('start'))
  steps.push(waitForKey(targetKey, 2900), capture)
  return { version: 1, targetKey, route, steps }
}
const plan = (key, ...steps) => plans.push(makePlan(key, ...steps))

// Check each short-lived toast before triggering the next operation.
function messages(view, pairs) {
  const actions = pairs.flatMap(([id, key]) => [
    first(view + '-' + id), ...observe(view + '.messages.' + key),
  ])
  plan(actions.at(-2).key, ...actions.slice(0, -2))
  // An older toast closing can displace the current one at screenshot time.
  // The repair pass starts with a fresh page and skips every verified Key.
  if (pairs.length > 1) {
    for (const [id, key] of pairs) {
      isolatedMessages.push(makePlan(view + '.messages.' + key, first(view + '-' + id)))
    }
  }
}
messages('billing', [['refresh', 'refreshed'], ['send', 'reminderSent'], ['refund', 'refundCreated'], ['void', 'invoiceVoided']])
messages('billing', [['reconcile', 'reconciled'], ['download', 'downloaded'], ['export', 'exported']])
messages('inventory', [['refresh', 'refreshed'], ['reserve', 'reserved'], ['transfer', 'transferred'], ['release', 'released']])
messages('inventory', [['count', 'countStarted'], ['freeze', 'frozen'], ['export', 'exported']])
messages('support', [['refresh', 'refreshed'], ['assign', 'assigned'], ['escalate', 'escalated'], ['resolve', 'resolved']])
messages('support', [['close', 'closed'], ['merge', 'merged'], ['export', 'exported']])
messages('releases', [['refresh', 'refreshed'], ['submit', 'submitted'], ['schedule', 'scheduled'], ['start', 'started']])
messages('releases', [['rollback', 'rollbackStarted']])

plan('billing.messages.noteSaved', first('billing-view'), choose('billing.detail.collectionNotes'), click(text('保存')))
plan('support.messages.noteSaved', first('support-view'), click(text('保存')))
plan('releases.detail.title', first('releases-view'), settle(410))
plan('releases.messages.created', click('releases-create-open'), until('releases-create-application'),
  click('releases-create-version'), click('releases-create-submit'))
for (const action of ['approve', 'reject']) {
  const submit = click('releases-approval-submit')
  plan('releases.messages.' + (action === 'approve' ? 'approved' : 'rejected'),
    first('releases-' + action), until('releases-approval-submit'), settle(360), capture,
    fill('releases-approval-comment', '短'), submit, ...observe('releases.validation.commentLength'),
    stage('review'), select('releases-approval-decision', label('releases.actions.' + action)),
    fill('releases-approval-comment', '本次版本变更已核对完毕'), submit)
}

const payment = click('billing-payment-submit')
plan('billing.messages.paymentRecorded', click('billing-payment-open'), until('billing-payment-submit'), settle(355), capture,
  payment, ...observe('billing.validation.invoiceRequired'),
  fill('billing-payment-amount', '0'), payment, ...observe('billing.validation.amountPositive'),
  fill('billing-payment-amount', '130000'), payment, ...observe('billing.validation.amountExceeded'),
  stage('valid'), select('billing-payment-invoice', 'INV-202608-0182'), select('billing-payment-method', label('billing.paymentMethods.bank')),
  fill('billing-payment-amount', '117'), fill('billing-payment-reference', 'DEMO-42'), payment)

const adjust = click('inventory-adjust-submit')
plan('inventory.messages.adjusted', click('inventory-adjust-open'), until('inventory-adjust-submit'), settle(360), capture,
  adjust, ...observe('inventory.validation.skuRequired'), fill('inventory-adjust-quantity', '12000'),
  fill('inventory-adjust-remark', '盘点差异'.repeat(51)), adjust, ...observe('inventory.validation.remarkLength'),
  stage('valid'), select('inventory-adjust-warehouse', '上海一号仓'), select('inventory-adjust-sku', 'SKU-10081'),
  select('inventory-adjust-reason', '盘点差异'), fill('inventory-adjust-quantity', '1'), fill('inventory-adjust-remark', '模拟盘点'), adjust)

const create = click('support-create-submit')
plan('support.messages.created', click('support-create-open'), until('support-create-submit'), settle(355), capture,
  create, ...observe('support.validation.customerRequired'), fill('support-create-subject', '短'),
  create, ...observe('support.validation.subjectLength'), stage('valid'), select('support-create-customer', '华东零售集团'),
  fill('support-create-subject', '客户服务问题登记'), fill('support-create-description', '用户请求更新物流订单的配送时间'), create)
const reply = click('support-reply-submit')
plan('support.messages.replied', first('support-reply'), until('support-reply-submit'), settle(355), capture,
  fill('support-reply-content', '短'), reply, ...observe('support.validation.replyLength'), stage('valid'),
  fill('support-reply-recipient', 'test@example.invalid'), fill('support-reply-content', '您的工单已经收到，请您稍后查收回复'), reply)

// Keep the wizard, validation failures, terms dialog and final state in one document.
const next = click('onboarding-next')
const enterprise = choose('onboarding.account.accountType.enterprise')
plan('onboarding.validation.usernamePattern', fill('onboarding-username', 'ab'), fill('onboarding-password', '1'), next,
  ...observe('onboarding.validation.usernameLength'), enterprise, next, ...observe('onboarding.validation.companyRequired'),
  fill('onboarding-username', 'invalid name'), next)
plan('onboarding.success.done',
  stage('account'), enterprise, fill('onboarding-username', 'DemoTeam42'), fill('onboarding-password', 'UserTest42'),
  fill('onboarding-team-name', '交付测试团队'), fill('onboarding-company', '示例企业'), next,
  stage('profile'), until('onboarding-bio'), settle(300), capture, fill('onboarding-bio', '个人简介'.repeat(22)),
  next, ...observe('onboarding.validation.bioLength'), fill('onboarding-bio', '测试账号'), fill('onboarding-full-name', '测试用户'), next,
  stage('preferences'), waitForKey('onboarding.preferences.heading'), settle(250), capture,
  click('onboarding-marketing'), settle(320), capture, next,
  stage('review'), until('onboarding-submit'), settle(250), capture, click('onboarding-submit'),
  ...observe('onboarding.validation.termsRequired'), click('onboarding-open-terms'), until('onboarding-terms-close'), settle(340), capture,
  click('onboarding-terms-close'), until('onboarding-terms-close', 'hidden'),
  stage('final'), click('onboarding-terms'), click('onboarding-submit'), until('onboarding-success'))

// The lab reads the failure switch on dispatch and again in the error handler.
const toggle = click(css('.el-switch'))
const search = click('orders-search-btn')
const results = [search, waitForKey('orders.states.success'), settle(300)]
plan('orders.states.quotaExceeded', toggle, settle(330), extend(220, 1800), search, waitForKey('orders.states.loading'), toggle)
plan('orders.states.loadFailed', toggle, search)
plan('orders.states.noResults', fill('orders-search', 'ZZZ_NOT_EXIST'), search)
plan('orders.states.loading', extend(260, 3200), search)
plan('orders.detail.title', ...results, capture,
  click({ ...css('[data-testid=orders-table] .el-table__body-wrapper .el-checkbox'), index: 0 }),
  ...observe('orders.batch.selected'), ...observe('orders.pagination.total'),
  stage('details'), first('orders-view-detail'), waitForKey('orders.detail.title'), settle(420), capture,
  waitForKey('orders.detail.timeline.title'), settle(150), capture, ...observe('orders.detail.close'))
plan('orders.export.success', click('orders-export'))
plan('orders.reprint.success', ...results, first('orders-reprint'))
plan('orders.cancelDialog.success', ...results, first('orders-cancel'), until('orders-cancel-confirm'),
  settle(380), capture, click('orders-cancel-confirm'))

const save = click('settings-save')
plan('settings.feedback.saved', fill('settings-email', 'test!'), save, ...observe('settings.validation.emailInvalid'),
  fill('settings-email', 'demo@example.invalid'), fill('settings-phone', '!'), save, ...observe('settings.validation.phoneInvalid'),
  fill('settings-phone', ''), save)
const security = choose('settings.tabs.security')
const update = click('settings-update-password')
plan('settings.feedback.passwordUpdated', security, choose('settings.security.password.title'), until('settings-new-password'),
  settle(340), capture, fill('settings-new-password', 't'), update, ...observe('settings.validation.passwordMismatch'),
  fill('settings-confirm-password', 't'), update, ...observe('settings.validation.passwordWeak'),
  fill('settings-new-password', 'Example123'), ...observe('settings.security.password.strength.medium'),
  stage('update'), fill('settings-new-password', 'Example123!'), ...observe('settings.security.password.strength.strong'),
  fill('settings-confirm-password', 'Example123!'), update)
const mfa = click({ ...css('#pane-security .el-switch'), index: 0 })
plan('settings.feedback.mfaDisabled', security, choose('settings.security.sessions.title'), settle(390), capture,
  choose('settings.security.mfa.title'), settle(386), capture, mfa, ...observe('settings.feedback.mfaEnabled'), stage('off'), mfa)
const feature = index => click({ ...css('#pane-advanced .el-collapse-item:nth-child(2) .el-switch'), index })
plan('settings.advanced.components.slots.footer', choose('settings.tabs.advanced'), settle(300), feature(0), feature(2),
  settle(350), capture, stage('components'), click(css('#pane-advanced .el-collapse-item:last-child .el-switch')), settle(350))

const newRole = click('permissions-new-role')
const submit = click('permissions-role-submit')
plan('permissions.validation.codeExists', newRole, settle(397), capture, submit, ...observe('permissions.validation.codeRequired'),
  fill('permissions-role-name', 'a'), fill('permissions-role-code', 'Z'), submit, ...observe('permissions.validation.codePattern'),
  stage('duplicate'), fill('permissions-role-code', 'admin'), submit)
plan('permissions.roleDialog.editTitle', first('permissions-edit'), settle(425))
plan('permissions.members.title', first('permissions-open-members'), settle(653))
plan('permissions.deleteDialog.failed', first('permissions-delete'), settle(425), capture, click('permissions-delete-confirm'))
plan('permissions.deleteDialog.success', newRole, fill('permissions-role-name', '测试空角色'), fill('permissions-role-code', 'demo_empty'),
  submit, settle(650), stage('empty'), until(text('测试空角色')),
  click({ kind: 'testId', value: 'permissions-delete', within: css('tr:has-text("测试空角色")') }), click('permissions-delete-confirm'))
const editTree = [first('permissions-permissions'), click('permissions-tree-save'), settle(400)]
plan('permissions.confirmDialog.success', ...editTree, capture, click('permissions-confirm-save'))
plan('permissions.log.empty', choose('permissions.tabs.log'), fill('permissions-log-filter', 'NONEXISTENT'))

plan('common.userMenu.logout', click('theme-menu'), settle(320), capture, stage('user'), click('user-menu'), settle(320))
plan('diagnostics.teleport.footer', click('diagnostics-teleport-open'), until('diagnostics-teleport-confirm'), settle(300))
plan('diagnostics.fragment.slots.footer', click(css('[data-testid=diagnostics-fragment-collapse] .el-collapse-item__header')),
  settle(378), ...observe('diagnostics.fragment.desc'))
plan('diagnostics.dynamic.statuses.failed', click(css('[data-testid=diagnostics-dynamic-collapse] .el-collapse-item__header')),
  settle(375), click(css('[data-testid=diagnostics-status]')), settle(380))

for (const kind of ['success', 'warning', 'info', 'error', 'plain']) {
  const message = 'notifications.messages.' + kind
  const notice = 'notifications.notifications.' + kind
  plan(notice + '.title', select('notifications-message-type', label(message + '.label')),
    click('notifications-send-message'), ...observe(message + '.text'), stage('notice'),
    select('notifications-notif-type', label(notice + '.label')), click('notifications-send-notif'), settle(420))
}
for (const [kind, outcome] of [['confirm', 'cancelled'], ['alert', 'confirmed'], ['prompt', 'entered']]) {
  const prefix = 'notifications.confirmations.'
  const confirm = css('div.el-message-box__btns button.el-button--primary')
  const cancel = css('div.el-message-box__btns button:first-child')
  const prompt = [click(confirm), ...observe(prefix + 'prompt.validation'), fill(css('div.el-message-box input'), '示例值')]
  plan(prefix + 'result.' + outcome, select('notifications-confirm-type', label(prefix + kind + '.label')),
    click('notifications-trigger'), until(confirm), settle(435), capture, ...(kind === 'prompt' ? prompt : []),
    stage('result'), click(outcome === 'cancelled' ? cancel : confirm), settle(342))
}

const send = click('request-lab-send')
const success = waitForKey('requestLab.states.success')
const scenario = kind => select('request-lab-scenario', label('requestLab.scenarios.' + kind + '.label'))
plan('requestLab.feedback.copied', send, success, settle(230), capture,
  ...observe('requestLab.response.responseHeaders'), stage('copy'), click('request-lab-copy'))
plan('requestLab.feedback.cleared', send, success, capture, click('request-lab-clear'))
for (const [kind, state] of [['partial', 'partial'], ['error', 'error'], ['empty', 'empty'], ['slow', 'loading'], ['retry', 'retrying']]) {
  const retry = [fill('request-lab-retry-delay', '2000'), control('blur', 'request-lab-retry-delay')]
  plan('requestLab.states.' + state, scenario(kind), ...observe('requestLab.scenarios.' + kind + '.desc'),
    stage('send'), ...(kind === 'retry' ? retry : []), send)
}
plan('requestLab.states.retryExhausted', scenario('retry'), fill('request-lab-max-retries', '1'),
  control('blur', 'request-lab-max-retries'), send)

plan('orders.filters.customerLevel.vip', click('orders-filter-toggle'), click('orders-filter-level'), settle(360))
const quantity = 'inventory-adjust-quantity'
plan('inventory.validation.quantityRequired', click('inventory-adjust-open'), until('inventory-adjust-submit'), settle(370),
  fill(quantity, '5'), control('blur', quantity), fill(quantity, ''), control('blur', quantity), adjust, settle(440))
// The default sweep sometimes catches this 500 ms state. Already captured
// targets are skipped, so also cover it explicitly for slower machines.
plan('diagnostics.lazy.loading', extend(500, 3200), click('diagnostics-lazy-open'))
const date = css('.el-dialog .el-date-editor input')
plan('releases.validation.windowRequired', click('releases-create-open'), until('releases-create-submit'),
  settle(380), click(date), settle(290), fill(date, '2027-06-01 09:00:00'), fill(date, ''),
  control('press', date, { key: 'Enter' }), settle(380))

// Only this lab uses the following in-memory Axios adapter contracts.
function adapter(target, method, url, ...actions) {
  const rule = {
    id: 'response', transport: 'axios', method, url,
    ...(method === 'GET' ? { status: 200, body: [] } : { status: 503, body: { code: 'SERVICE_UNAVAILABLE' } }),
  }
  plan(target, stage('fixture', [rule]), ...actions, { type: 'waitForMock', id: rule.id, timeoutMs: 2500 })
}
adapter('orders.export.failed', 'POST', '/api/orders/export', click('orders-export'))
adapter('orders.cancelDialog.failed', 'POST', '/api/orders/*/cancel', ...results, first('orders-cancel'),
  until('orders-cancel-confirm'), settle(320), click('orders-cancel-confirm'))
adapter('orders.reprint.failed', 'POST', '/api/orders/*/reprint', ...results, first('orders-reprint'))
adapter('permissions.members.empty', 'GET', '/api/roles/*/members', first('permissions-open-members'), settle(500))
adapter('permissions.roles.empty', 'GET', '/api/roles', settle(450))
adapter('permissions.confirmDialog.failed', 'PUT', '/api/permissions/tree', ...editTree, click('permissions-confirm-save'))

console.log(JSON.stringify(process.argv.includes('--isolated-messages') ? isolatedMessages : plans))
