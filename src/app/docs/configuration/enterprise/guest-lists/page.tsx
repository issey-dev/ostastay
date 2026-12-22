import type { Metadata } from "next"
import { Callout, DocTitle, H2, Pager, Shot, Table, Where } from "../../../components"

export const metadata: Metadata = { title: "Guest lists" }

export default function GuestLists() {
  return (
    <>
      <DocTitle
        title="Guest lists"
        lead="The drop-down lists on a guest profile: nationalities, VIP levels and more. Shared by every property, because a guest profile is."
      />
      <Where path="Hub › Enterprise › Guest Lists" who="Property Setup (create and update to edit)" />

      <H2>Nationalities</H2>
      <p>
        Already complete: the country and nationality list MIRA uses for Green Tax guest registration, with MIRA&apos;s names and a flag
        for each. It feeds nationality, address country and document-issuing country everywhere, so every guest&apos;s nationality is one
        MIRA accepts. Where MIRA knows a country by more than one name (Ivory Coast, Cote d&apos;Ivoire), searching any of them finds it.
        There is nothing to set up, but you can:
      </p>
      <ul>
        <li><strong>Rename</strong> an entry to the wording your guests or authorities expect. The reset icon restores the standard name.</li>
        <li>Add your own entry with a 2–3 letter <strong>Code</strong> that is not already a country code and a <strong>Nationality</strong> label, then choose <strong>Add nationality</strong>. Only entries you added can be removed. MIRA doesn&apos;t know an added entry, so a guest with one is held back from MIRA as missing a nationality.</li>
      </ul>

      <H2>Fixed lists</H2>
      <p>
        Title, gender and identification type are the same for every enterprise and can&apos;t be changed, because MIRA accepts only
        these values for Green Tax guest registration:
      </p>
      <Table
        head={["List", "Entries"]}
        rows={[
          ["Title", "Mr, Mrs, Ms."],
          ["Gender", "Male, Female. Picking a title fills in the gender when it is empty."],
          ["Identification type", "Passport, National ID, Visa, Driver's license, Other."],
        ]}
      />

      <H2>Guest profile lists</H2>
      <Callout title="These start empty" tone="warn">
        <p>
          A new enterprise has no classifications or VIP levels. The matching drop-downs on guest profiles stay empty until you fill
          these lists, so do it before your front office starts creating profiles.
        </p>
      </Callout>
      <Shot name="ent-guest-lists" alt="The Guest Lists page: nationalities, and tabs for classification, VIP level, dietary requirements and preferences." />
      <Table
        head={["Tab", "Typical entries"]}
        rows={[
          ["Profile classification", "Regular, Repeat guest, Corporate."],
          ["VIP level", "Silver, Gold, Platinum."],
          ["Dietary requirements", "Vegetarian, Vegan, Gluten-free, Halal."],
          ["Preferences", "Quiet room, High floor, Extra pillows."],
        ]}
      />
      <p>For each entry, type a <strong>Code (internal)</strong> and a <strong>Display value</strong>, then <strong>Add</strong>:</p>
      <ul>
        <li>The <strong>code</strong> is stored on profiles and can never be changed, so keep it short and stable, e.g. <code>GOLD</code>. It is uppercased for you.</li>
        <li>The <strong>display value</strong> is what staff see. Edit it any time with the pencil.</li>
        <li>The <strong>arrows</strong> set the order the drop-down shows everywhere.</li>
        <li>
          <strong>Delete</strong> (you are asked to confirm) hides an entry from new choices; profiles that already use it keep it. <strong>Show deleted</strong>{" "}
          lists deleted entries so you can <strong>Restore</strong> one, and adding a deleted code again restores it.
        </li>
      </ul>
      <p>
        Reservation lists (special requests, transport types, housekeeping requests) and room-feature lists belong to each property.
        They are covered in <a href="/docs/configuration/property/reservations">Reservations</a> and{" "}
        <a href="/docs/configuration/property/rooms">Rooms &amp; inventory</a>.
      </p>
      <Pager href="/docs/configuration/enterprise/guest-lists" />
    </>
  )
}
