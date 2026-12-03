import { applyCouponToTotal } from "./coupons.js";

const money = (value) =>
  Math.max(0, Math.round((Number(value) || 0) * 100) / 100);

export const invoiceTotalWithAppliedDiscount = ({
  computedTotal,
  procurementActualCost = 0,
  coupon = null,
  persistedCouponDiscount = 0,
} = {}) => {
  const base = money(computedTotal);
  const discounted = coupon
    ? applyCouponToTotal(base, coupon).discountedTotal
    : money(base - persistedCouponDiscount);
  return {
    couponDiscount: money(base - discounted),
    total: money(discounted + procurementActualCost),
  };
};

export default invoiceTotalWithAppliedDiscount;
