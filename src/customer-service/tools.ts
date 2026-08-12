import type { ToolDefinition } from '../tools/registry.js';
import type {
  CustomerServiceStore,
  OrderStatus,
  SupportTicket,
  TicketPriority,
} from './store.js';

type CustomerIdProvider = () => string;

const SERVICE_POLICIES = [
  {
    topic: '七天无理由退款',
    keywords: ['退款', '退货', '七天', '无理由'],
    content: '商品签收后 7 天内，在商品完好且不影响二次销售的情况下，可以申请七天无理由退款。',
  },
  {
    topic: '退款到账时间',
    keywords: ['到账', '退款时间', '多久'],
    content: '退款审核通常需要 1-3 个工作日；审核通过后，款项按原支付渠道退回。',
  },
  {
    topic: '物流异常',
    keywords: ['物流', '快递', '没有更新', '丢件'],
    content: '物流超过 48 小时未更新时，可以创建物流工单，由专员联系承运商核查。',
  },
  {
    topic: '隐私保护',
    keywords: ['隐私', '个人信息', '数据'],
    content: '客服只能访问当前已认证客户的订单和工单，不会展示其他客户信息。',
  },
];

export function createCustomerServiceTools(
  store: CustomerServiceStore,
  getCustomerId: CustomerIdProvider,
): ToolDefinition[] {
  const getCustomerProfile: ToolDefinition = {
    name: 'get_customer_profile',
    description: '获取当前已登录客户的基本资料和会员等级。不要要求客户提供 customer_id',
    parameters: { type: 'object', properties: {}, required: [], additionalProperties: false },
    isConcurrencySafe: true,
    isReadOnly: true,
    execute: async () => {
      const customer = store.getCustomer(getCustomerId());
      return customer || '当前客户身份无效';
    },
  };

  const listMyOrders: ToolDefinition = {
    name: 'list_my_orders',
    description: '查询当前客户自己的订单列表，可按订单状态筛选',
    parameters: {
      type: 'object',
      properties: {
        status: {
          type: 'string',
          enum: ['processing', 'shipped', 'delivered', 'refund_pending', 'refunded'],
          description: '可选的订单状态',
        },
      },
      required: [],
      additionalProperties: false,
    },
    isConcurrencySafe: true,
    isReadOnly: true,
    execute: async ({ status }: { status?: OrderStatus }) => {
      return store.listOrders(getCustomerId(), status);
    },
  };

  const getOrderDetail: ToolDefinition = {
    name: 'get_order_detail',
    description: '查询当前客户某个订单的商品、金额、状态和物流信息',
    parameters: {
      type: 'object',
      properties: { order_id: { type: 'string', description: '订单号' } },
      required: ['order_id'],
      additionalProperties: false,
    },
    isConcurrencySafe: true,
    isReadOnly: true,
    execute: async ({ order_id }: { order_id: string }) => {
      return store.getOrder(getCustomerId(), order_id)
        || '订单不存在或不属于当前客户';
    },
  };

  const checkRefundEligibility: ToolDefinition = {
    name: 'check_refund_eligibility',
    description: '根据订单状态、签收时间和售后政策检查当前客户的订单是否可以退款。退款前必须先调用',
    parameters: {
      type: 'object',
      properties: { order_id: { type: 'string', description: '订单号' } },
      required: ['order_id'],
      additionalProperties: false,
    },
    isConcurrencySafe: true,
    isReadOnly: true,
    execute: async ({ order_id }: { order_id: string }) => {
      return store.checkRefundEligibility(getCustomerId(), order_id);
    },
  };

  const requestRefund: ToolDefinition = {
    name: 'request_refund',
    description: '为当前客户提交退款申请。只有客户明确确认退款后才能调用，且必须传 confirmed=true',
    parameters: {
      type: 'object',
      properties: {
        order_id: { type: 'string', description: '订单号' },
        reason: { type: 'string', description: '客户提供的退款原因' },
        confirmed: { type: 'boolean', description: '客户是否已经明确确认提交退款' },
      },
      required: ['order_id', 'reason', 'confirmed'],
      additionalProperties: false,
    },
    isConcurrencySafe: false,
    isReadOnly: false,
    execute: async ({
      order_id,
      reason,
      confirmed,
    }: { order_id: string; reason: string; confirmed: boolean }) => {
      if (!confirmed) return '未提交：需要客户明确确认退款';
      return store.requestRefund(getCustomerId(), order_id, reason);
    },
  };

  const createSupportTicket: ToolDefinition = {
    name: 'create_support_ticket',
    description: '创建人工客服工单。适用于物流异常、超出售后政策或问题无法自动解决的情况',
    parameters: {
      type: 'object',
      properties: {
        category: {
          type: 'string',
          enum: ['logistics', 'refund', 'product', 'account', 'other'],
        },
        description: { type: 'string', description: '问题描述' },
        order_id: { type: 'string', description: '关联订单号，可选' },
        priority: { type: 'string', enum: ['normal', 'high', 'urgent'] },
      },
      required: ['category', 'description', 'priority'],
      additionalProperties: false,
    },
    isConcurrencySafe: false,
    isReadOnly: false,
    execute: async ({
      category,
      description,
      order_id,
      priority,
    }: {
      category: SupportTicket['category'];
      description: string;
      order_id?: string;
      priority: TicketPriority;
    }) => {
      try {
        return store.createTicket(getCustomerId(), {
          category,
          description,
          orderId: order_id,
          priority,
        });
      } catch (error) {
        return `工单创建失败：${error instanceof Error ? error.message : String(error)}`;
      }
    },
  };

  const listMyTickets: ToolDefinition = {
    name: 'list_my_tickets',
    description: '查询当前客户已创建的售后工单及处理状态',
    parameters: { type: 'object', properties: {}, required: [], additionalProperties: false },
    isConcurrencySafe: true,
    isReadOnly: true,
    execute: async () => store.listTickets(getCustomerId()),
  };

  const searchServicePolicy: ToolDefinition = {
    name: 'search_service_policy',
    description: '查询退款、物流、到账时间和隐私等客服政策。回答政策问题时使用，不要凭空编造',
    parameters: {
      type: 'object',
      properties: { query: { type: 'string', description: '客户的政策问题或关键词' } },
      required: ['query'],
      additionalProperties: false,
    },
    isConcurrencySafe: true,
    isReadOnly: true,
    execute: async ({ query }: { query: string }) => {
      const normalized = query.toLowerCase();
      const matches = SERVICE_POLICIES.filter(policy =>
        policy.keywords.some(keyword => normalized.includes(keyword.toLowerCase())),
      );
      return matches.length > 0 ? matches : '没有找到匹配政策，请创建人工客服工单';
    },
  };

  return [
    getCustomerProfile,
    listMyOrders,
    getOrderDetail,
    checkRefundEligibility,
    requestRefund,
    createSupportTicket,
    listMyTickets,
    searchServicePolicy,
  ];
}
