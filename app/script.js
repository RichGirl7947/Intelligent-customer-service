const state = {
  sessionId: crypto.randomUUID(),
  bootstrap: null,
  sending: false,
};

const elements = {
  chat: document.getElementById('chat-messages'),
  form: document.getElementById('chat-form'),
  input: document.getElementById('message-input'),
  send: document.getElementById('send-button'),
  count: document.getElementById('character-count'),
  orders: document.getElementById('order-list'),
  trace: document.getElementById('trace-list'),
  toast: document.getElementById('toast'),
  sidebar: document.getElementById('sidebar'),
};

const statusLabels = {
  processing: '处理中',
  shipped: '运输中',
  delivered: '已签收',
  refund_pending: '退款审核中',
  refunded: '已退款',
};

const toolLabels = {
  get_customer_profile: '读取客户画像',
  list_my_orders: '查询客户订单',
  get_order_detail: '读取订单详情',
  check_refund_eligibility: '检查退款资格',
  request_refund: '提交退款申请',
  create_support_ticket: '创建人工工单',
  list_my_tickets: '查询售后工单',
  search_service_policy: '搜索客服政策',
};

function setText(id, value) {
  const node = document.getElementById(id);
  if (node) node.textContent = String(value);
}

function formatTime(date = new Date()) {
  return date.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' });
}

function showToast(message, type = 'success') {
  elements.toast.textContent = message;
  elements.toast.className = `toast show ${type === 'error' ? 'error' : ''}`;
  window.clearTimeout(showToast.timer);
  showToast.timer = window.setTimeout(() => {
    elements.toast.className = 'toast';
  }, 2800);
}

function appendMessage(role, text, meta = '') {
  const row = document.createElement('div');
  row.className = `message-row ${role}`;

  const avatar = document.createElement('div');
  avatar.className = 'message-avatar';
  avatar.textContent = role === 'agent' ? 'AI' : '我';

  const bubble = document.createElement('div');
  bubble.className = 'message-bubble';
  const body = document.createElement('div');
  body.textContent = text;
  bubble.appendChild(body);

  const metadata = document.createElement('div');
  metadata.className = 'message-meta';
  metadata.textContent = meta || formatTime();
  bubble.appendChild(metadata);

  row.append(avatar, bubble);
  elements.chat.appendChild(row);
  elements.chat.scrollTop = elements.chat.scrollHeight;
  return row;
}

function appendTyping() {
  const row = document.createElement('div');
  row.className = 'message-row agent';
  row.id = 'typing-row';
  row.innerHTML = '<div class="message-avatar">AI</div><div class="message-bubble"><div class="typing"><i></i><i></i><i></i></div></div>';
  elements.chat.appendChild(row);
  elements.chat.scrollTop = elements.chat.scrollHeight;
  return row;
}

function renderBootstrap(data, showGreeting = false) {
  state.bootstrap = data;
  const { customer, metrics, runtime, tickets } = data;
  const initial = customer.name.slice(-1);

  setText('runtime-mode', `${runtime.model} · 在线`);
  setText('active-tools', runtime.activeTools);
  setText('metric-sessions', metrics.sessionsToday);
  setText('metric-automation', metrics.automationRate);
  setText('metric-response', metrics.averageResponseSeconds);
  setText('metric-satisfaction', metrics.satisfaction);
  document.getElementById('automation-progress').style.width = `${metrics.automationRate}%`;

  setText('chat-avatar', initial);
  setText('profile-avatar', initial);
  setText('chat-customer-name', customer.name);
  setText('chat-customer-id', customer.id);
  setText('tier-badge', `${customer.tier} member`);
  setText('profile-name', customer.name);
  setText('profile-id', customer.id);
  setText('profile-tier', customer.tier.toUpperCase());
  setText('profile-joined', customer.joinedAt);
  setText('profile-tickets', `${tickets.length} 个`);

  renderOrders(data.orders);
  if (showGreeting) {
    appendMessage(
      'agent',
      `您好，${customer.name}！我是 Super Support 智能客服。\n我已经安全加载了您的订单信息，可以帮您查询物流、判断退款资格或创建售后工单。`,
      `${runtime.model} · ${formatTime()}`,
    );
  }
}

function renderOrders(orders) {
  elements.orders.replaceChildren();
  for (const order of orders.slice(0, 3)) {
    const item = document.createElement('button');
    item.type = 'button';
    item.className = 'order-item';
    item.dataset.prompt = `查询订单 ${order.id} 的详细状态`;

    const thumb = document.createElement('span');
    thumb.className = 'order-thumb';
    thumb.textContent = order.status === 'shipped' ? '↗' : '□';

    const copy = document.createElement('span');
    copy.className = 'order-copy';
    const name = document.createElement('strong');
    name.textContent = order.items[0]?.name || '订单商品';
    const id = document.createElement('span');
    id.textContent = order.id;
    copy.append(name, id);

    const side = document.createElement('span');
    side.className = 'order-side';
    const price = document.createElement('strong');
    price.textContent = `¥${order.total}`;
    const status = document.createElement('span');
    status.className = `status-chip ${order.status}`;
    status.textContent = statusLabels[order.status] || order.status;
    side.append(price, status);

    item.append(thumb, copy, side);
    elements.orders.appendChild(item);
  }
}

function renderTrace(events, durationMs) {
  elements.trace.replaceChildren();
  const items = events.length > 0
    ? events
    : [{ type: 'complete', toolName: 'direct-response', preview: '模型直接回复，无需调用业务工具' }];

  for (const event of items.slice(-6)) {
    const row = document.createElement('div');
    row.className = 'trace-item';
    const marker = document.createElement('div');
    marker.className = 'trace-marker';
    marker.textContent = event.type === 'tool-call' ? '→' : '✓';
    const copy = document.createElement('div');
    copy.className = 'trace-copy';
    const title = document.createElement('strong');
    title.textContent = toolLabels[event.toolName] || event.toolName || 'Agent 完成';
    const detail = document.createElement('span');
    detail.textContent = event.type === 'tool-call'
      ? `Step ${event.step || 1} · 参数已通过 Schema 校验`
      : (event.preview || `${durationMs}ms 完成`);
    copy.append(title, detail);
    row.append(marker, copy);
    elements.trace.appendChild(row);
  }
}

async function loadBootstrap(showGreeting = false) {
  const response = await fetch('/api/bootstrap');
  if (!response.ok) throw new Error('无法加载客服数据');
  renderBootstrap(await response.json(), showGreeting);
}

async function sendMessage(message) {
  const text = message.trim();
  if (!text || state.sending) return;
  state.sending = true;
  elements.send.disabled = true;
  elements.input.value = '';
  elements.count.textContent = '0 / 2000';
  appendMessage('customer', text);
  const typing = appendTyping();

  try {
    const response = await fetch('/api/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ message: text, sessionId: state.sessionId }),
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || '客服请求失败');

    typing.remove();
    const tokenCount = (result.usage?.inputTokens || 0) + (result.usage?.outputTokens || 0);
    appendMessage('agent', result.text, `${result.model} · ${result.durationMs}ms · ${tokenCount} tokens`);
    renderTrace(result.events || [], result.durationMs);
    await loadBootstrap(false);
  } catch (error) {
    typing.remove();
    appendMessage('agent', '抱歉，服务暂时不可用。问题已经保留，请稍后重试。', '系统降级响应');
    showToast(error.message || '请求失败', 'error');
  } finally {
    state.sending = false;
    elements.send.disabled = false;
    elements.input.focus();
  }
}

elements.form.addEventListener('submit', (event) => {
  event.preventDefault();
  sendMessage(elements.input.value);
});

elements.input.addEventListener('keydown', (event) => {
  if (event.key === 'Enter' && !event.shiftKey) {
    event.preventDefault();
    elements.form.requestSubmit();
  }
});

elements.input.addEventListener('input', () => {
  elements.count.textContent = `${elements.input.value.length} / 2000`;
  elements.input.style.height = 'auto';
  elements.input.style.height = `${Math.min(elements.input.scrollHeight, 100)}px`;
});

document.addEventListener('click', (event) => {
  const promptButton = event.target.closest('[data-prompt]');
  if (promptButton) sendMessage(promptButton.dataset.prompt);

  const nav = event.target.closest('.nav-item');
  if (nav) {
    document.querySelectorAll('.nav-item').forEach(item => item.classList.remove('active'));
    nav.classList.add('active');
    if (nav.dataset.section !== 'workspace') {
      showToast('当前面试版本聚焦客服工作台，模块入口已预留');
    }
  }
});

document.getElementById('refresh-button').addEventListener('click', async () => {
  try {
    await loadBootstrap(false);
    showToast('客户数据已刷新');
  } catch (error) {
    showToast(error.message, 'error');
  }
});

document.getElementById('menu-button').addEventListener('click', () => {
  elements.sidebar.classList.toggle('open');
});

const today = new Date();
setText('today-label', today.toLocaleDateString('zh-CN', { month: 'short', day: 'numeric' }));

loadBootstrap(true).catch((error) => {
  showToast(error.message, 'error');
  appendMessage('agent', '客服工作台初始化失败，请确认 Web Server 已启动。', '连接失败');
});
