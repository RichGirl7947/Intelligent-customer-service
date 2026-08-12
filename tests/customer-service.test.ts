import { describe, expect, it } from 'vitest';
import { CustomerServiceStore } from '../src/customer-service/store.js';
import { createCustomerServiceTools } from '../src/customer-service/tools.js';

function getTool(name: string) {
  const store = new CustomerServiceStore();
  const tools = createCustomerServiceTools(store, () => 'cust_001');
  const tool = tools.find(item => item.name === name);
  if (!tool) throw new Error(`Missing tool: ${name}`);
  return { store, tool };
}

describe('CustomerServiceStore', () => {
  it('isolates orders by authenticated customer', () => {
    const store = new CustomerServiceStore();

    expect(store.getOrder('cust_001', 'SO20260808001')).toBeDefined();
    expect(store.getOrder('cust_001', 'SO20260808099')).toBeUndefined();
    expect(store.checkRefundEligibility('cust_001', 'SO20260808099')).toMatchObject({
      eligible: false,
      reason: '订单不存在或不属于当前客户',
    });
  });

  it('accepts refunds delivered within seven days', () => {
    const store = new CustomerServiceStore();
    expect(store.checkRefundEligibility('cust_001', 'SO20260808001')).toMatchObject({
      eligible: true,
      refundAmount: 399,
      nextAction: 'request_refund',
    });
  });

  it('routes shipped and expired orders to human support', () => {
    const store = new CustomerServiceStore();

    expect(store.checkRefundEligibility('cust_001', 'SO20260809002')).toMatchObject({
      eligible: false,
      nextAction: 'create_ticket',
    });
    expect(store.checkRefundEligibility('cust_001', 'SO20260720003')).toMatchObject({
      eligible: false,
      nextAction: 'create_ticket',
    });
  });

  it('moves an eligible order into refund processing', () => {
    const store = new CustomerServiceStore();
    const result = store.requestRefund('cust_001', 'SO20260808001', '不符合预期');

    expect(result).toMatchObject({ success: true, refundAmount: 399 });
    expect(store.getOrder('cust_001', 'SO20260808001')?.status).toBe('refund_pending');
  });

  it('creates sequential tickets for the current customer', () => {
    const store = new CustomerServiceStore();
    const ticket = store.createTicket('cust_001', {
      orderId: 'SO20260809002',
      category: 'logistics',
      description: '物流超过 48 小时未更新',
      priority: 'high',
    });

    expect(ticket).toMatchObject({ id: 'TK000001', customerId: 'cust_001', status: 'open' });
    expect(store.listTickets('cust_002')).toHaveLength(0);
  });
});

describe('customer service tools', () => {
  it('requires explicit confirmation before submitting a refund', async () => {
    const { store, tool } = getTool('request_refund');
    const result = await tool.execute({
      order_id: 'SO20260808001',
      reason: '不需要了',
      confirmed: false,
    });

    expect(result).toBe('未提交：需要客户明确确认退款');
    expect(store.getOrder('cust_001', 'SO20260808001')?.status).toBe('delivered');
  });

  it('never accepts a customer id from model input', async () => {
    const { tool } = getTool('get_order_detail');
    const result = await tool.execute({
      order_id: 'SO20260808099',
      customer_id: 'cust_002',
    });

    expect(result).toBe('订单不存在或不属于当前客户');
  });

  it('returns matching service policies', async () => {
    const { tool } = getTool('search_service_policy');
    const result = await tool.execute({ query: '退款多久可以到账' });

    expect(result).toEqual(expect.arrayContaining([
      expect.objectContaining({ topic: '退款到账时间' }),
    ]));
  });
});
