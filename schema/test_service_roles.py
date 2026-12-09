"""Offline checks for service_roles.sql and its applier (work item 19).

What PostgreSQL actually granted can only be asked of a live cluster;
apply_all_seed.verify_service_roles does that on every apply. These tests pin
what the file *says* and how the applier wires it.
"""
import contextlib
import io
import re
import unittest
from unittest.mock import Mock, patch

import apply_all_seed as seed
from load_schema import split_sql
from schema_manifest import seed_run_files

SQL = (seed.REPO_ROOT / 'schema/service_roles.sql').read_text()
CODE = '\n'.join(line for line in SQL.splitlines() if not line.lstrip().startswith('--'))
ROLES = ('orgiq_app_middleware', 'orgiq_graph_writer', 'orgiq_kb_service')


class ServiceRolesSqlTests(unittest.TestCase):
    def test_no_password_and_no_default_privileges(self):
        self.assertNotRegex(CODE, re.compile(r'\bPASSWORD\b', re.I))
        self.assertNotRegex(CODE, re.compile(r'ALTER\s+DEFAULT\s+PRIVILEGES', re.I))

    def test_escalation_attributes_are_negated_never_granted(self):
        for attr in ('SUPERUSER', 'CREATEDB', 'CREATEROLE', 'REPLICATION', 'BYPASSRLS'):
            self.assertNotRegex(CODE, re.compile(rf'(?<!NO){attr}\b'), attr)

    def test_no_grant_all_truncate_references_or_trigger(self):
        for grant in re.findall(r"GRANT[^;']*", CODE, re.I):
            privileges = re.split(r'\bON\b', grant, maxsplit=1, flags=re.I)[0]
            self.assertNotRegex(privileges, re.compile(r'\b(ALL|TRUNCATE|REFERENCES|TRIGGER)\b', re.I), grant)

    def test_the_writer_never_deletes(self):
        writer = CODE[CODE.index('$WRITER$'):CODE.rindex('$WRITER$')]
        self.assertNotIn('DELETE', writer)
        self.assertIn('GRANT SELECT, INSERT, UPDATE ON TABLE public.%I TO orgiq_graph_writer', writer)

    def test_the_writer_list_stays_inside_the_org_graph(self):
        writable = re.search(r'WRITABLE CONSTANT text\[\] := ARRAY\[(.*?)\];', CODE, re.S).group(1)
        names = set(re.findall(r"'([a-z_]+)'", writable))
        self.assertTrue(names)
        for forbidden in ('app_users', 'user_tenant_roles', 'tenants', 'knowledge_bases', 'bedrock_kb'):
            self.assertNotIn(forbidden, names)

    def test_the_knowledge_base_role_touches_bedrock_kb_only(self):
        kb = CODE[CODE.index('$KB$'):CODE.rindex('$KB$')]
        self.assertEqual(set(re.findall(r'ON TABLE (\S+) TO orgiq_kb_service', kb)), {'public.bedrock_kb'})

    def test_the_middleware_gets_no_ddl_beyond_create_on_public(self):
        ddl = re.findall(r'GRANT\s+CREATE\s+ON\s+SCHEMA\s+(\w+)\s+TO\s+(\w+)', CODE, re.I)
        self.assertEqual(ddl, [('public', 'orgiq_app_middleware')])


class ServiceRolesApplierTests(unittest.TestCase):
    def test_role_files_run_just_before_the_end_of_the_seed(self):
        files = seed_run_files()
        self.assertEqual(files[-3:], ['schema/service_roles.sql', 'schema/graph_readonly_role.sql',
                                      'schema/row_level_security.sql'])

    def test_every_role_has_a_secret(self):
        self.assertEqual(tuple(sorted(r for r, _, _ in seed.SERVICE_ROLES)), ROLES)
        for role, secret, _ in seed.SERVICE_ROLES:
            self.assertTrue(secret.startswith('orgiq-aurora-') and secret.endswith('-credentials'), secret)

    def test_roles_only_applies_every_role_file_then_sets_and_verifies_every_password(self):
        rds = Mock()
        with patch.object(seed, 'get_cluster_info', return_value=('cluster', 'admin', 'db')), \
                patch.object(seed.boto3, 'client', return_value=rds), \
                patch.object(seed, 'set_readonly_password', return_value=0), \
                patch.object(seed, 'verify_readonly_role', return_value=0), \
                patch.object(seed, 'set_service_role_passwords', return_value=0) as passwords, \
                patch.object(seed, 'verify_service_roles', return_value=0) as verify, \
                contextlib.redirect_stdout(io.StringIO()):
            self.assertEqual(seed.main(['--roles-only']), 0)
        expected = [s for f in seed.ROLE_FILES for s in split_sql((seed.REPO_ROOT / f).read_text())]
        self.assertEqual([c.kwargs['sql'] for c in rds.execute_statement.call_args_list], expected)
        passwords.assert_called_once()
        verify.assert_called_once()

    def test_dry_run_names_every_role_file_and_login_and_calls_no_aws(self):
        out = io.StringIO()
        with patch.object(seed, 'get_cluster_info') as cluster, patch.object(seed.boto3, 'client') as client, \
                contextlib.redirect_stdout(out):
            self.assertEqual(seed.main(['--roles-only', '--dry-run']), 0)
        cluster.assert_not_called()
        client.assert_not_called()
        for path in seed.ROLE_FILES:
            self.assertIn(f'would apply {path}', out.getvalue())
        for role, secret, _ in seed.SERVICE_ROLES:
            self.assertIn(f'{role} from {secret}', out.getvalue())

    def test_a_missing_service_secret_is_a_failure_and_alters_nothing(self):
        rds = Mock()
        with patch.object(seed, '_load_password', return_value=None), contextlib.redirect_stdout(io.StringIO()):
            self.assertEqual(seed.set_service_role_passwords(rds, 'c', 's', 'db', 'r'), len(seed.SERVICE_ROLES))
        rds.execute_statement.assert_not_called()

    def test_a_wrong_engine_answer_fails_verification(self):
        rds = Mock()
        # Every probe answers True: the "must not" ones are then wrong.
        rds.execute_statement.return_value = {'records': [[{'booleanValue': True}] * len(seed.SERVICE_ROLE_PROBES)]}
        with contextlib.redirect_stdout(io.StringIO()):
            failures = seed.verify_service_roles(rds, 'c', 's', 'db')
        self.assertEqual(failures, sum(1 for *_, want in seed.SERVICE_ROLE_PROBES if not want))


if __name__ == '__main__':
    unittest.main()


class ServiceSqlIsGrantedTests(unittest.TestCase):
    """Every table an agent's own SQL names is granted to the login it runs as (D-10).

    A grep-level check: the agent's login comes from DB_LOGIN in
    infra/lib/agentcore-runtime-stack.ts, its grants from the role file's
    lists, and its tables from FROM / JOIN / INTO / UPDATE in its non-test
    Python (CTE names and comments skipped). Model-written SQL (search and
    advisor's guarded queries) is not here: the grants and RLS bound it.
    """
    ROOT = seed.REPO_ROOT

    @staticmethod
    def _array(sql, name, block):
        body = sql[sql.index(block):sql.rindex(block)]
        found = re.search(rf'{name} CONSTANT text\[\] := ARRAY\[(.*?)\];', body, re.S)
        return set(re.findall(r"'([a-z_]+)'", found.group(1))) if found else set()

    def granted(self):
        writer = self._array(CODE, 'WRITABLE', '$WRITER$') | self._array(CODE, 'READABLE', '$WRITER$')
        reader_sql = (self.ROOT / 'schema/graph_readonly_role.sql').read_text()
        reader_code = '\n'.join(l for l in reader_sql.splitlines() if not l.lstrip().startswith('--'))
        return {'writer': writer, 'reader': self._array(reader_code, 'READABLE', '$GRANTS$')}

    def logins(self):
        stack = (self.ROOT / 'infra/lib/agentcore-runtime-stack.ts').read_text()
        block = re.search(r'const DB_LOGIN[^{]*\{(.*?)\};', stack, re.S).group(1)
        return dict(re.findall(r"'?([a-z-]+)'?:\s*'(reader|writer|none)'", block))

    def tables_named(self, agent):
        files = [p for p in (self.ROOT / 'agents' / agent).glob('*.py') if not p.name.startswith('test_')]
        if any('_shared.kb_resolver' in p.read_text() for p in files):
            files.append(self.ROOT / 'agents/_shared/kb_resolver.py')
        tables = set()
        for path in files:
            code = '\n'.join(l for l in path.read_text().splitlines() if not l.lstrip().startswith('#'))
            ctes = set(re.findall(r'(?:\bWITH|,)\s+([a-z_]+)\s+AS\s*\(', code))
            named = set(re.findall(r'\b(?:FROM|JOIN|INTO|UPDATE)\s+([a-z_]+)\b', code))
            tables |= named - ctes
        return tables

    def test_the_logins_and_lists_are_read(self):
        logins = self.logins()
        self.assertEqual(logins.get('scoring'), 'writer')
        self.assertEqual(logins.get('search'), 'reader')
        granted = self.granted()
        self.assertIn('people', granted['writer'])
        self.assertIn('people', granted['reader'])

    def test_every_table_an_agent_names_is_granted_to_its_login(self):
        granted = self.granted()
        checked = 0
        for agent, login in self.logins().items():
            if login == 'none':
                continue
            missing = sorted(self.tables_named(agent) - granted[login])
            self.assertEqual(missing, [], f'{agent} runs as the {login} login but its SQL names {missing}')
            checked += 1
        self.assertGreaterEqual(checked, 4)

    def test_review_mentions_is_read_by_the_scoring_job_only(self):
        # P-27: performance reviews left the shared corpus; only scoring reads their signal.
        self.assertIn('review_mentions', self.tables_named('scoring'))
        granted = self.granted()
        self.assertIn('review_mentions', granted['writer'])
        self.assertNotIn('review_mentions', granted['reader'])
        middleware = CODE[CODE.index('$MIDDLEWARE$'):]
        self.assertRegex(middleware, r'REVOKE ALL PRIVILEGES ON TABLE public\.review_mentions FROM orgiq_app_middleware')
