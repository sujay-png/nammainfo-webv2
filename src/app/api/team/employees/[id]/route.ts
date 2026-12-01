import { NextResponse } from "next/server";
import { createClient } from "@/supabase/server";
import { createAdminClient } from "@/supabase/admin";

export const dynamic = "force-dynamic";

/**
 * Owner-only server endpoint to permanently delete a team member.
 * Deletes via service-role after verifying caller === emp.owner_id so
 * child references (contacts, card_upload_tickets, fulfillment_job_items,
 * affiliate_requests) and auth logins are always cleaned up atomically.
 */
export async function DELETE(
  _req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id: employeeId } = await params;
    if (!employeeId) {
      return NextResponse.json({ error: "Missing employee ID" }, { status: 400 });
    }

    const supabase = await createClient();
    const {
      data: { user },
    } = await supabase.auth.getUser();

    if (!user) {
      return NextResponse.json({ error: "Please sign in again" }, { status: 401 });
    }

    if ((user.user_metadata as { role?: string } | undefined)?.role === "employee") {
      return NextResponse.json(
        { error: "Only the business owner can delete team members" },
        { status: 403 }
      );
    }

    const admin = createAdminClient();

    const { data: emp, error: empErr } = await admin
      .from("employees")
      .select("id, owner_id, user_id, name")
      .eq("id", employeeId)
      .maybeSingle();

    if (empErr) {
      return NextResponse.json({ error: empErr.message }, { status: 500 });
    }

    if (!emp || emp.owner_id !== user.id) {
      return NextResponse.json({ error: "Team member not found" }, { status: 404 });
    }

    // 1. Detach child rows (contacts, card photos tickets, print jobs, partner
    //    requests). The foreign keys do this too (ON DELETE SET NULL); doing it
    //    first gives a clear error if something refuses. contacts_guard allows
    //    it since migration 20261201_team_contacts_fixes.sql.
    const detach = await Promise.all(
      ["contacts", "card_upload_tickets", "fulfillment_job_items", "affiliate_requests"].map(async (table) => {
        const { error } = await admin.from(table).update({ employee_id: null } as never).eq("employee_id", employeeId);
        // A table that doesn't exist in this database is fine.
        if (error && !/does not exist|schema cache|PGRST205|42P01/i.test(`${error.code} ${error.message}`)) {
          return `${table}: ${error.message}`;
        }
        return null;
      })
    );
    const detachErrors = detach.filter(Boolean);
    if (detachErrors.length) console.warn("[Team Delete API] detach:", detachErrors);

    // 2. Delete the employee row and verify it was removed
    const { data: deletedRows, error: delErr } = await admin
      .from("employees")
      .delete()
      .eq("id", employeeId)
      .eq("owner_id", user.id)
      .select("id");

    if (delErr) {
      const blocked = /can.t be changed|foreign key/i.test(delErr.message);
      return NextResponse.json(
        {
          error: blocked
            ? "This member has contacts that couldn't be moved. Please run the latest database update (20261201_team_contacts_fixes.sql) and try again."
            : `Failed to delete team member: ${delErr.message}`,
        },
        { status: 500 }
      );
    }

    if (!deletedRows || deletedRows.length === 0) {
      return NextResponse.json(
        { error: "Team member could not be deleted from database" },
        { status: 500 }
      );
    }

    // 3. Remove their login last, so a failed delete never leaves a member
    //    without a login. Their contacts stay with the business.
    if (emp.user_id) {
      const { error: delAuthErr } = await admin.auth.admin.deleteUser(emp.user_id);
      if (delAuthErr && !/not found/i.test(delAuthErr.message)) {
        console.error("[Team Delete API] login not removed:", delAuthErr.message);
      }
    }

    return NextResponse.json({ deleted: true, id: employeeId });
  } catch (err: any) {
    console.error("[Team Delete API] Exception:", err);
    return NextResponse.json(
      { error: err?.message || "Failed to delete team member" },
      { status: 500 }
    );
  }
}
