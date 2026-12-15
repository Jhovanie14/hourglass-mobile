import Link from "next/link"
import { redirect } from "next/navigation"
import { ArrowLeft, Info } from "lucide-react"
import { isAdmin } from "@/lib/auth"
import { MembersTable } from "@/components/settings/members-table"
import { getPhoneNumbers } from "../phone-numbers/actions"
import { getMembers } from "./actions"

export default async function MembersPage() {
  // Admin-only — verified server-side.
  if (!(await isAdmin())) {
    redirect("/dashboard")
  }

  const [members, phoneNumbers] = await Promise.all([getMembers(), getPhoneNumbers()])
  const lines = phoneNumbers.map((p) => ({ id: p.id, label: p.label, color: p.color }))

  return (
    <div className="space-y-6 p-4 sm:p-6">
      {/* Header */}
      <div className="space-y-3">
        <Link
          href="/dashboard/profile"
          className="inline-flex items-center gap-1.5 text-sm text-muted-foreground transition-colors hover:text-foreground"
        >
          <ArrowLeft className="h-4 w-4" />
          Profile
        </Link>
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-foreground">Members</h1>
          <p className="mt-1 text-sm text-muted-foreground">
            Choose which phone lines each member can use and see
          </p>
        </div>
      </div>

      {/* Info banner */}
      <div className="flex gap-3 rounded-lg border border-blue-500/20 bg-blue-500/10 px-4 py-3 text-sm text-foreground">
        <Info className="mt-0.5 h-4 w-4 shrink-0 text-blue-500" />
        <p>
          A member limited to specific lines only rings for those lines, can only call and text
          from them, and only sees their calls, voicemails, texts and contacts. This applies on
          the web, the browser extension and the mobile app. Changes take effect straight away.
        </p>
      </div>

      <MembersTable members={members} lines={lines} />
    </div>
  )
}
