import type { Metadata } from "next"
import { Callout, DocTitle, H2, H3, Pager, Shot, Table, Where } from "../../../components"

export const metadata: Metadata = { title: "Channel manager" }

export default function ChannelManager() {
  return (
    <>
      <DocTitle
        title="Channel manager"
        lead="Share availability and prices with online travel agencies through your channel manager, and receive their bookings as reservations."
      />
      <Where path="Hub › Channel Manager (sidebar)" who="Integrations (update to change mapping and send)" />

      <H2>1. The connection</H2>
      <p>
        You connect each property to your own Beds24 account from the <strong>Channel Manager</strong> page, with an invite code
        and the property&apos;s Beds24 id. The{" "}
        <a href="/docs/configuration/property/channel-manager-setup">Connect your channel manager</a> guide walks through it,
        including the webhook. Uppsolut can also connect a property through its own account if you ask. Once connected, the page
        shows <strong>Connected</strong>, when it was last checked, and whether the webhook is set. <strong>Check</strong> tests the
        connection.
      </p>
      <p>
        <strong>ZimmerStack</strong> is a second channel manager, available as an add-on to your licence. Uppsolut connects the
        property for you, so there is no key or webhook to set up. You then match rooms and rates and go live, as below. If the
        add-on is switched off, the page shows <strong>Paused</strong>: rooms and prices are no longer sent, and the channels keep
        selling what they last had.
      </p>
      <p>Before mapping, set up room types, rate plans and prices (<a href="/docs/configuration/property/rooms">steps 5</a> and <a href="/docs/configuration/property/rates">6</a>), and create the same room types and rates in your channel-manager account.</p>

      <H2>2. Mapping</H2>
      <Where path="Hub › Channel Manager › Mapping" />
      <Shot name="prop-channel-mapping" alt="The channel manager Mapping page with Sharing, Room type, Rate plan, Inventory and Defaults tabs." />
      <Table
        head={["Tab", "What to do"]}
        rows={[
          ["Room type", "Enter the channel manager's room ID next to each room type; it saves when you leave the field. With ZimmerStack, pick the room from the list instead. Switch Share off to hold a room type back. Pseudo room types can't be mapped."],
          ["Rate plan", "Beds24: optionally map rate plans to a price slot (1–16). ZimmerStack: pick its rate for each rate plan, once per room type. Matching a room type to a different room clears its rates, so pick them again."],
          ["Defaults", "Choose the Default rate plan (required) and Default meal plan for incoming bookings, then Save."],
          ["Inventory", "Resync sends availability again, with a preview first."],
          ["Sharing", "The Share switch. It can only be switched on once every active room type is mapped. ZimmerStack also needs the property to go live first (below)."],
        ]}
      />
      <Callout title="Choose a default rate plan" tone="warn">
        <p>
          Incoming bookings are turned into reservations automatically, but only once a <strong>Default rate plan</strong> is chosen
          and their room type is mapped. Until then they wait, unconverted, on the Inbound Bookings page.
        </p>
      </Callout>
      <H3>Checking before you share</H3>
      <p>
        Use <strong>Send prices for a date range</strong> (Rate plan tab) or <strong>Resync</strong> (Inventory tab) to preview
        exactly what would be sent: × for stop-sell, 0 for sold out, — for no price, and a list of room types not published and why.
        The note under the preview says what your channel manager does with nights that have no price. When it looks right, switch <strong>Share</strong> on. From then on availability and prices are sent automatically, a year
        ahead. A stop sale you set or lift is sent to the channel straight away rather than waiting for the next automatic update,
        and the channel can never book through a stop sale.
      </p>

      <H3>Going live with ZimmerStack</H3>
      <p>
        ZimmerStack publishes nothing until the property goes live, once. The <strong>Going live</strong> card on the Sharing tab
        lists its checks and what to do about each.
      </p>
      <ol>
        <li>Match the room types and rate plans, and enter prices for the coming year.</li>
        <li>
          Choose <strong>Send a year of prices</strong>. ZimmerStack keeps them without publishing. Then{" "}
          <strong>Check again</strong>.
        </li>
        <li>
          When every check has passed, choose <strong>Go live</strong>. Your rooms and prices go on sale on the connected channels
          and Share is turned on. This cannot be undone; to stop sending later, switch Share off.
        </li>
      </ol>

      <H2>3. Inbound Bookings and the Exchange Log</H2>
      <ul>
        <li>
          <strong>Inbound Bookings</strong> lists bookings received from the channel manager and what became of each: the
          reservation it created, or why it is waiting (such as an unmapped room or no default rate plan). Waiting bookings are
          retried automatically once fixed. An <strong>Overbooking</strong> badge means
          more rooms were sold than you have. Resolve it before arrival, then <strong>Acknowledge</strong> it.
        </li>
        <li><strong>Exchange Log</strong> records every message sent and received, for troubleshooting with Uppsolut. A line with <code>ari.push.refused</code> gives the reason ZimmerStack did not take some of the prices or nights sent. A night whose price is refused is closed until its price is accepted.</li>
      </ul>
      <Pager href="/docs/configuration/property/channel-manager" />
    </>
  )
}
