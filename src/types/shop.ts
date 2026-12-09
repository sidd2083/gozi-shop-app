export type SubOrderStatus =
  | 'PENDING_ACCEPTANCE'
  | 'ACCEPTED'
  | 'PREPARING'
  | 'PACKED'
  | 'ASSIGNED_TO_RIDER'
  | 'PICKED_UP'
  | 'DELIVERED'
  | 'REJECTED'
  | 'CANCELLED'
  | 'FAILED';

export interface ShopAccountMapping {
  uid: string;
  shopId: string;
  loginId: string;
  email: string;
  isActive: boolean;
}

export interface ShopStockEntry {
  inStock: boolean;
  stockCount: number;
  reservedCount?: number;
  priceOverride?: number;
  updatedAt?: string;
}

export interface Shop {
  id: string;
  name: string;
  ownerName?: string;
  phone: string;
  address: string;
  latitude: number;
  longitude: number;
  isActive: boolean;
  isOpen: boolean;
  isAcceptingOrders: boolean;
  isTemporarilyClosed?: boolean;
  platformFeePercent: number;
  grossSales: number;
  completedOrders: number;
  pendingPayout: number;
  totalPaidOut: number;
  shopStock?: Record<string, ShopStockEntry>;
  assignedProductIds?: string[];
  expoPushToken?: string;
}

export interface SubOrderItem {
  productId: string;
  name: string;
  imageUrl?: string;
  unit: string;
  qty: number;
  unitPrice: number;
  subtotal: number;
}

export interface SubOrder {
  id: string;
  subOrderNumber: string;
  parentOrderId: string;
  parentOrderNumber: string;
  shopId: string;
  shopName: string;
  customerName: string;
  customerPhone: string;
  items: SubOrderItem[];
  subtotal: number;
  platformFee: number;
  shopEarnings: number;
  pickupOtp?: string;
  pickupOtpVerified?: boolean;
  status: SubOrderStatus;
  stockReserved?: boolean;
  riderId?: string | null;
  riderName?: string | null;
  riderPhone?: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ShopLedgerEntry {
  id: string;
  shopId: string;
  subOrderNumber: string;
  type: 'ORDER_DELIVERED' | 'REFUND_ADJUSTMENT' | 'PAYOUT_SETTLED';
  grossSales: number;
  commissionDeducted: number;
  netEarnings: number;
  deliveredDate: string;
  createdAt: string;
}
