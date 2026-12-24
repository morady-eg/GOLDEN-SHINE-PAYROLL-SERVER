# Temporary staging bootstrap

This file exists only to trigger the isolated staging deployment of a one-time Ops bootstrap route. The route requires the BOOTSTRAP_SECRET Worker secret and refuses to run unless the D1 users table is empty. Remove this file and the temporary route after the first staging Ops account is created.
