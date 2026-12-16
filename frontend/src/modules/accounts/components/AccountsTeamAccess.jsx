import AccountsStaffManager from "./AccountsStaffManager";

export default function AccountsTeamAccess({ onChanged }) {
  return (
    <section className="accounts-tool-panel accounts-team-access" id="accounts-team-panel">
      <header className="accounts-tool-header"><div><span>Finance team security</span><h2>Team &amp; Access</h2><p>Approve bursars, suspend access and provision finance-office accounts.</p></div></header>
      <AccountsStaffManager onChanged={onChanged} />
    </section>
  );
}
