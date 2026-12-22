import type { Metadata } from "next"
import { Table, Callout, DocTitle, H2, H3, Pager, Shot, Where } from "../../../components"

export const metadata: Metadata = { title: "Green Tax register" }

export default function GreenTax() {
  return (
    <>
      <DocTitle
        title="Green Tax register"
        lead="For Maldives properties: the numbered register of guests liable for Green Tax, checked and marked as filed each month."
      />
      <Where path="Hub › Controls › Green Tax" who="Green Tax Registrations (update to correct or file)" />
      <p>
        There is nothing to set up. The rates are on <a href="/docs/configuration/property/finance">Finance › Tax</a>, and posting is
        switched on <a href="/docs/configuration/property/night-audit">Night Audit</a>. Read this before your first month-end, and
        give the permission to whoever files with MIRA.
      </p>

      <H2>How numbers are given</H2>
      <p>
        Night audit gives each guest who stays 12 hours or more in a real room the next <strong>Reg No</strong>. Numbering restarts
        at 1 every year. The 12-hour rule uses either actual check-in times or your standard times, as chosen on Finance › Tax.
      </p>
      <p>
        <strong>Every guest gets a number</strong>: the main guest and every accompanying or sharing guest on the booking, including
        guests who pay no Green Tax. A guest added to a stay after arrival gets a number at the next night audit.
      </p>

      <H2>Who pays Green Tax</H2>
      <p>
        Green Tax is charged per person, per night. Each guest profile has a <strong>Green Tax category</strong>, MIRA&apos;s four
        categories:
      </p>
      <Table
        head={["Category", "Who", "Pays Green Tax"]}
        rows={[
          ["1", "Persons subject to Green Tax. Every new profile starts here.", "Yes"],
          ["2", "Maldivians. Set automatically when the nationality is Maldivian, and locked.", "No"],
          ["3", "Persons not subject to Green Tax (other than Maldivians), for example work permit holders. Pick it on the profile.", "No"],
          ["4", "Under the exemption age (2 by default, set on Finance › Tax) at check-in. Worked out from the birth date, never picked.", "No"],
        ]}
      />
      <p>
        Anyone booked as an infant pays none either, and the rest of a booking still pays. Keep the birth date and nationality up to
        date: Green Tax is charged from what the profile says on the night. For people on a booking who aren&apos;t named, the
        booking&apos;s adults and children pay.
      </p>

      <H2>Sending registrations to MIRA</H2>
      <p>
        MIRA&apos;s Maldives Guest Information System (MGIS) takes guest registrations through its API or as an uploaded file. The{" "}
        <strong>Missing Profile Information</strong> report shows guests who still need a title, gender, birth date, identification,
        nationality, country of residence or room. MIRA needs these before it accepts a guest.
      </p>
      <H3>Through the API</H3>
      <ol className="docs-steps">
        <li>In MGIS, your primary user creates an API key for this property.</li>
        <li>
          Here, in <strong>MIRA connection</strong>, paste the key and save. The address is MIRA&apos;s test address until MIRA gives
          you the live one.
        </li>
        <li>
          Choose <strong>Test connection</strong>. It shows MIRA&apos;s booking methods and visa categories next to what the app sends
          for each, so you can check they match.
        </li>
        <li>
          Set <strong>Send stays checking out from</strong>, then turn on <strong>Send automatically</strong>. New registrations go to
          MIRA within minutes, and again when something changes, such as the check-out. <strong>Send now</strong> sends at once.
        </li>
      </ol>
      <p>
        <strong>Sent to MIRA</strong> lists guests MIRA refused, with MIRA&apos;s reason, and guests still missing details. Fix the
        profile and the guest is sent again. MIRA can&apos;t change a guest&apos;s name or ID number, so when either is corrected the
        app cancels the old MIRA record and registers the guest again. Removing a registration here also cancels it at MIRA.
      </p>
      <H3>As a file</H3>
      <p>
        Run the <strong>MIRA Guest Upload</strong> report (Reports › Financial) for the month and download it as <strong>CSV</strong>.
        It is MIRA&apos;s upload template, ready to upload, and its <strong>Issues</strong> column shows what is missing. MIRA allows the
        file only until your property must use the API.
      </p>
      <p>
        The booking method comes from the booking&apos;s travel agent, or its source when the agent has none; a booking with neither
        is FIT. Set <strong>Booking Method</strong> on each travel agent, company and source profile.
      </p>
      <Shot name="prop-green-tax" alt="The Green Tax register: year selector, needs-correction list, monthly filing and correction history." />

      <H2>Each month</H2>
      <ol className="docs-steps">
        <li>
          <strong>Needs correction</strong> lists numbers to fix, for example a guest numbered who shouldn&apos;t have been.{" "}
          <strong>Remove</strong> or <strong>Close gap</strong> with a reason; later numbers move down by one, so the register stays
          without gaps.
        </li>
        <li>
          When the month is complete (the business date has passed it) and nothing needs correcting, file it with MIRA, then choose{" "}
          <strong>Mark as filed</strong>, with an optional note. Months are filed in order.
        </li>
      </ol>
      <Callout title="Filing is final" tone="warn">
        <p>Once a month is marked as filed, its numbers are frozen and it can&apos;t be un-filed. Check it before you mark it.</p>
      </Callout>
      <Pager href="/docs/configuration/property/green-tax" />
    </>
  )
}
