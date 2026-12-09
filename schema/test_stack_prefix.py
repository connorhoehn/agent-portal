"""The loaders find the Aurora stack through the deploy's stack prefix; no AWS calls."""
import json
import os
import tempfile
import unittest
from pathlib import Path
from unittest.mock import Mock, patch

import load_schema


def _stack_outputs():
    return {'Stacks': [{'Outputs': [
        {'OutputKey': 'ClusterArn', 'OutputValue': 'cluster'},
        {'OutputKey': 'CredentialsSecretArn', 'OutputValue': 'secret'},
        {'OutputKey': 'DbName', 'OutputValue': 'db'},
    ]}]}


class StackPrefixTests(unittest.TestCase):
    def _lookup(self, env):
        cf = Mock()
        cf.describe_stacks.return_value = _stack_outputs()
        with patch.dict(os.environ, env, clear=False), \
                patch.object(load_schema.boto3, 'client', return_value=cf):
            info = load_schema.get_cluster_info()
        self.assertEqual(info, ('cluster', 'secret', 'db'))
        return cf.describe_stacks.call_args.kwargs['StackName']

    def test_default_is_the_lab_environment_prefix(self):
        with patch.dict(os.environ, {}, clear=False):
            os.environ.pop('ENV_STACK_PREFIX', None)
            os.environ.pop('ENV', None)
            self.assertEqual(self._lookup({}), 'OrgIQ-Aurora')

    def test_deploy_exported_prefix_wins(self):
        self.assertEqual(self._lookup({'ENV_STACK_PREFIX': 'Staging'}), 'Staging-Aurora')

    def test_named_environment_file_is_read(self):
        with tempfile.TemporaryDirectory() as tmp:
            envs = Path(tmp) / 'infra' / 'environments'
            envs.mkdir(parents=True)
            (envs / 'qa.json').write_text(json.dumps({'stackPrefix': 'OrgIQQa'}))
            fake_file = Path(tmp) / 'schema' / 'load_schema.py'
            with patch.object(load_schema, '__file__', str(fake_file)), \
                    patch.dict(os.environ, {'ENV': 'qa'}, clear=False):
                os.environ.pop('ENV_STACK_PREFIX', None)
                self.assertEqual(load_schema.aurora_stack_name(), 'OrgIQQa-Aurora')

    def test_missing_or_broken_environment_keeps_the_default(self):
        with tempfile.TemporaryDirectory() as tmp:
            fake_file = Path(tmp) / 'schema' / 'load_schema.py'
            with patch.object(load_schema, '__file__', str(fake_file)), \
                    patch.dict(os.environ, {'ENV': 'nowhere'}, clear=False):
                os.environ.pop('ENV_STACK_PREFIX', None)
                self.assertEqual(load_schema.aurora_stack_name(), 'OrgIQ-Aurora')


if __name__ == '__main__':
    unittest.main()
