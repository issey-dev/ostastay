import { propertyPage } from "@/lib/hub-page"
import { HubPageHeader } from "@/components/hub/hub-page-header"
import { Card, CardContent } from "@/components/ui/card"
import { CheckCircle2, ArrowLeftRight } from "@/components/icons"
import { connectedPropertyIds } from "@/lib/channels/status"

// All a hotel sees of its channel manager: connected or not. Uppsolut runs every connection on
// its own account, from the Osta console (DECISIONS.md, 2026-12-22).
export default async function HubPropertyChannelManagerPage({ params }: { params: Promise<{ slug: string; propertyId: string }> }) {
  const { property, item } = await propertyPage(params, "channel-manager")
  const connected = (await connectedPropertyIds([property.id])).has(property.id)
  return (
    <div className="space-y-6">
      <HubPageHeader title={item.title} icon={item.icon} scope="property" hint="Whether this property is connected to its booking channels. Uppsolut sets the connection up and looks after it." />
      <Card>
        <CardContent className="flex items-start gap-3">
          <span className={connected ? "mt-0.5 text-success" : "mt-0.5 text-muted-foreground"}>
            {connected ? <CheckCircle2 className="h-5 w-5" /> : <ArrowLeftRight className="h-5 w-5" />}
          </span>
          <div className="space-y-1">
            <p className="font-medium">{connected ? "Connected" : "Not connected"}</p>
            <p className="text-sm text-muted-foreground">
              {connected
                ? "Your rooms and prices are sent to your booking channels, and their bookings arrive as reservations."
                : "Your rooms and prices are not being sent to any booking channel."}{" "}
              Uppsolut manages this connection. To connect a channel, change what is sold or report a problem, contact Uppsolut.
            </p>
          </div>
        </CardContent>
      </Card>
    </div>
  )
}
