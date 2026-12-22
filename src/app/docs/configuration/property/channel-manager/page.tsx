import type { Metadata } from "next"
import { Callout, DocTitle, H2, Pager, Shot, Table, Where } from "../../../components"

export const metadata: Metadata = { title: "Channel manager" }

export default function ChannelManager() {
  return (
    <>
      <DocTitle
        title="Channel manager"
        lead="Sell on Booking.com, Expedia, Airbnb, Agoda and other booking sites. Your rooms and prices go out on their own, and the bookings come in as reservations."
      />
      <Where path="Hub › Channel Manager (sidebar)" who="Integrations (view)" />

      <p>
        Uppsolut sets up and runs the channel manager for you, through <strong>ZimmerStack</strong>. It is an add-on to your
        licence. There is no account to open, no key to paste and nothing to map: you tell Uppsolut which booking sites you want,
        and the page shows whether the property is connected.
      </p>

      <H2>1. What the page tells you</H2>
      <Shot name="prop-channel-connected" alt="The Channel Manager page of a connected property, showing Connected." />
      <Table
        head={["Status", "Means"]}
        rows={[
          ["Connected", "Your rooms and prices are being sent to your booking sites, and their bookings arrive as reservations."],
          ["Not connected", "Nothing is being sent or received. Either the property has not been set up yet, or the connection has stopped. Uppsolut is told about a connection that stops and works on it; contact Uppsolut if you expected it to be connected."],
        ]}
      />
      <Shot name="prop-channel-not-connected" alt="The Channel Manager page of a property that is not connected." />
      <p>The Hub Overview shows the same status for every property.</p>

      <H2>2. What Uppsolut needs from you</H2>
      <ul>
        <li>
          Your room types, rate plans and prices set up here (<a href="/docs/configuration/property/rooms">step 5</a> and{" "}
          <a href="/docs/configuration/property/rates">step 6</a>), with a price for every night of the coming year.
        </li>
        <li>Which booking sites you sell on, and your sign-in for them when Uppsolut connects them with you.</li>
        <li>
          Which rate plan and meal plan an online booking should get when the booking site does not say.
        </li>
      </ul>
      <Callout title="Tell Uppsolut before you change these" tone="warn">
        <p>
          A new room type or rate plan is not sold online until Uppsolut has matched it. Tell them when you add, replace or retire
          one, or want one taken off the booking sites.
        </p>
      </Callout>

      <H2>3. What happens on its own</H2>
      <ul>
        <li>Availability and prices are sent as they change, a year ahead.</li>
        <li>
          A <a href="/docs/operations/stop-sale">stop sale</a> you set or lift is sent straight away. A booking site can never book
          through one.
        </li>
        <li>A night without a price is closed on the booking sites until you enter one.</li>
        <li>
          Bookings, changes and cancellations arrive as reservations. What the desk does with a change is in the{" "}
          <a href="/docs/operations/desk">Front desk guide</a>.
        </li>
      </ul>

      <H2>4. When a booking does not fit</H2>
      <p>
        If two booking sites sell the last room at the same moment, the second booking is still accepted, because the guest already
        has a confirmation. The Hub Overview then shows a red <strong>overbooking to resolve</strong> message with the booking
        numbers. Find each guest a room before they arrive, then tell Uppsolut so the message can be cleared.
      </p>
      <Pager href="/docs/configuration/property/channel-manager" />
    </>
  )
}
