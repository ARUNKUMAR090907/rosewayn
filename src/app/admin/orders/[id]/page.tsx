import { OrderDetail } from "@/components/admin/Orders";
export default async function Page({ params }: { params: Promise<{ id: string }> }) { return <OrderDetail id={(await params).id} />; }
