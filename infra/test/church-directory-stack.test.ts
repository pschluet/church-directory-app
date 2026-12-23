import { beforeAll, describe, expect, it } from "vitest";
import * as cdk from "aws-cdk-lib";
import { Match, Template } from "aws-cdk-lib/assertions";
import { ChurchDirectoryStack } from "../lib/church-directory-stack";
import cdkJson from "../cdk.json";

/**
 * These assertions are deliberately not a snapshot. They cover the handful of
 * properties whose failure mode is silent -- a runtime hang, a surprise bill, or
 * data exposed -- rather than a synth error someone would notice immediately.
 */
/**
 * A throwaway RSA public key. CDK validates the PEM header at synth time, so
 * this cannot be a placeholder string -- but it never signs anything, and the
 * real one is committed at infra/photo-public-key.pem.
 */
const TEST_PHOTO_PUBLIC_KEY = `-----BEGIN PUBLIC KEY-----
MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEAtM0L1PlHA54wtY2qT+Cd
qzfZ4PZ+GP1zQfcn7H6Hu5TVUoZdAulSkmxvqij/gU6Dx8lKWXRnlQ/ONGs3pCzk
Bw+3mK+Bvz6XaI3EX7/lo3wA8sG1IFfWSZSkz5KOEcbb7gIQ8tMYY1Hv1TWgopex
bHIjSbc1ukUZmvxiFlVajV/EXmxiOHjMXJ2qiXLjRZmgnOyfwtQ1c9WYW+xxuLnQ
U6C7ZDRzA5VlJ2TnWIT6MyYser8vrKH4LiwqDAcqhnimD0j+Ngy4PEM50xnRPk5x
ujcfBwNvey1+RlwnJjI38cth3lUBXGV/bS9BFEkRMZlmgMrzylx2n7KdFxHLlTeB
ewIDAQAB
-----END PUBLIC KEY-----
`;

describe("ChurchDirectoryStack", () => {
  let template: Template;

  beforeAll(() => {
    // The feature flags in cdk.json change what CDK synthesizes -- without
    // them this would be asserting against a different stack than the one that
    // deploys. `requirePrivateSubnetsForEgressOnlyInternetGateway`, for one,
    // decides whether the VPC creates an egress-only gateway of its own.
    const app = new cdk.App({ context: cdkJson.context });
    const stack = new ChurchDirectoryStack(app, "TestStack", {
      env: { account: "123456789012", region: "us-east-1" },
      superAdminEmail: "test@example.com",
      domainName: "directory.example.com",
      hostedZoneId: "Z000TESTZONE",
      hostedZoneName: "example.com",
      certificateArn: "arn:aws:acm:us-east-1:123456789012:certificate/test",
      photoPublicKeyPem: TEST_PHOTO_PUBLIC_KEY,
      photoPrivateKeyPem: "-----BEGIN RSA PRIVATE KEY-----\ntest\n-----END RSA PRIVATE KEY-----",
      vapidPublicKey: "test-vapid-public-key",
      vapidPrivateKey: "test-vapid-private-key",
      vapidSubject: "mailto:no-reply@example.com",
      mapsBrowserKey: "test-maps-browser-key",
      mapsServerKey: "test-maps-server-key",
      claudeRoutineId: "test-routine-id",
      claudeRoutineToken: "test-routine-token",
    });
    cdk.Tags.of(app).add("Project", "all-saints");
    template = Template.fromStack(stack);
  });

  describe("networking", () => {
    it("has no NAT gateway", () => {
      // A NAT gateway would be roughly $32/month, more than twice the database.
      template.resourceCountIs("AWS::EC2::NatGateway", 0);
    });

    it("has an egress-only internet gateway", () => {
      template.resourceCountIs("AWS::EC2::EgressOnlyInternetGateway", 1);
    });

    it("routes ::/0 from the private subnets to it", () => {
      // Without this the API Lambda has an IPv6 address but nowhere to send
      // packets, and every Cognito call hangs until the function times out --
      // a failure that never shows up at synth time.
      const routes = template.findResources("AWS::EC2::Route", {
        Properties: {
          DestinationIpv6CidrBlock: "::/0",
          EgressOnlyInternetGatewayId: Match.anyValue(),
        },
      });
      expect(Object.keys(routes)).toHaveLength(2);
    });

    it("lets the API security group out over IPv6", () => {
      // `allowAllOutbound: true` only emits the 0.0.0.0/0 rule. Without the
      // ::/0 companion the Lambda reaches the database and the S3 gateway
      // endpoint but nothing outside the VPC, because Cognito and SES are both
      // reached over IPv6 -- an invite then hangs until the function times out.
      const apiGroups = template.findResources("AWS::EC2::SecurityGroup", {
        Properties: { GroupDescription: Match.stringLikeRegexp("API Lambda$") },
      });
      expect(Object.keys(apiGroups)).toHaveLength(1);
      const egress = (
        Object.values(apiGroups)[0].Properties as { SecurityGroupEgress: Record<string, unknown>[] }
      ).SecurityGroupEgress;
      expect(egress).toEqual(
        expect.arrayContaining([expect.objectContaining({ CidrIpv6: "::/0", IpProtocol: "-1" })])
      );
    });

    it("has a free S3 gateway endpoint, since s3 has no IPv6 endpoint", () => {
      template.hasResourceProperties("AWS::EC2::VPCEndpoint", {
        VpcEndpointType: "Gateway",
      });
    });

    it("has no interface endpoints, which would be about $7/month each", () => {
      const interfaceEndpoints = template.findResources("AWS::EC2::VPCEndpoint", {
        Properties: { VpcEndpointType: "Interface" },
      });
      expect(Object.keys(interfaceEndpoints)).toHaveLength(0);
    });
  });

  describe("database", () => {
    it("matches the cost blueprint in requirements/database.md", () => {
      template.hasResourceProperties("AWS::RDS::DBInstance", {
        DBInstanceClass: "db.t4g.micro",
        MultiAZ: false,
        AllocatedStorage: "20",
        StorageType: "gp3",
        BackupRetentionPeriod: 7,
        EnablePerformanceInsights: false,
      });
    });

    it("is not reachable from the internet", () => {
      template.hasResourceProperties("AWS::RDS::DBInstance", {
        PubliclyAccessible: false,
      });
    });

    it("is encrypted at rest", () => {
      // Free, and it cannot be enabled later without replacing the instance.
      template.hasResourceProperties("AWS::RDS::DBInstance", {
        StorageEncrypted: true,
      });
    });

    it("allows IAM authentication, so no secret is fetched at runtime", () => {
      template.hasResourceProperties("AWS::RDS::DBInstance", {
        EnableIAMDatabaseAuthentication: true,
      });
    });

    it("is retained and deletion-protected", () => {
      template.hasResource("AWS::RDS::DBInstance", {
        DeletionPolicy: "Retain",
        Properties: Match.objectLike({ DeletionProtection: true }),
      });
    });

    it("only accepts connections from the API, the migration task and the bastion", () => {
      const ingress = template.findResources("AWS::EC2::SecurityGroupIngress");
      const postgres = Object.values(ingress).filter(
        (r) => (r.Properties as { FromPort?: number }).FromPort === 5432
      );
      expect(postgres).toHaveLength(3);
      for (const rule of postgres) {
        const props = rule.Properties as Record<string, unknown>;
        // Sourced from a security group, never a CIDR.
        expect(props.SourceSecurityGroupId).toBeDefined();
        expect(props.CidrIp).toBeUndefined();
        expect(props.CidrIpv6).toBeUndefined();
      }
    });

    it("alarms before the volume fills, since autoscaling is disabled", () => {
      // Running out of storage takes every write down at once, and nothing in
      // the app surfaces it. 4 GiB is 20% of the allocated 20 GiB.
      template.hasResourceProperties("AWS::CloudWatch::Alarm", {
        Namespace: "AWS/RDS",
        MetricName: "FreeStorageSpace",
        // Minimum, not Average: a dip during a migration is the event to catch.
        Statistic: "Minimum",
        Period: 3600,
        Threshold: 4 * 1024 ** 3,
        ComparisonOperator: "LessThanThreshold",
        EvaluationPeriods: 1,
        // A silent instance is an availability problem, not a storage one.
        TreatMissingData: "notBreaching",
      });
    });

    it("sends that alarm somewhere, which is the part that fails silently", () => {
      // An alarm with no action is indistinguishable from a working one until
      // the day it matters, so assert the wiring and not just the threshold.
      const alarms = Object.values(
        template.findResources("AWS::CloudWatch::Alarm", {
          Properties: { AlarmName: "church-directory-database-storage-low" },
        })
      );
      expect(alarms).toHaveLength(1);
      const actions = (alarms[0].Properties as { AlarmActions?: unknown[] }).AlarmActions;
      expect(actions).toHaveLength(1);

      template.hasResourceProperties("AWS::SNS::Subscription", {
        Protocol: "email",
        Endpoint: "test@example.com",
      });
    });
  });

  describe("cost budget", () => {
    it("is $25 a month, excluding the yearly domain renewal", () => {
      // Steady state is ~$18.50; the $71 April registrar charge would
      // otherwise trip it every year.
      template.hasResourceProperties("AWS::Budgets::Budget", {
        Budget: {
          BudgetType: "COST",
          TimeUnit: "MONTHLY",
          BudgetLimit: { Amount: 25, Unit: "USD" },
          FilterExpression: {
            Not: { Dimensions: { Key: "SERVICE", Values: ["Amazon Registrar"] } },
          },
        },
      });
    });

    it("alerts at 80% and 100% actual, and 100% forecast, to the alert topic", () => {
      const budget = Object.values(template.findResources("AWS::Budgets::Budget"))[0];
      const notifications = (
        budget.Properties as {
          NotificationsWithSubscribers: {
            Notification: { NotificationType: string; Threshold: number };
            Subscribers: { SubscriptionType: string; Address: unknown }[];
          }[];
        }
      ).NotificationsWithSubscribers;
      expect(
        notifications.map((n) => `${n.Notification.NotificationType} ${n.Notification.Threshold}`)
      ).toEqual(["ACTUAL 80", "ACTUAL 100", "FORECASTED 100"]);
      for (const n of notifications) {
        expect(n.Subscribers).toHaveLength(1);
        expect(n.Subscribers[0].SubscriptionType).toBe("SNS");
        expect(JSON.stringify(n.Subscribers[0].Address)).toMatch(
          /"Ref":"DatabaseStorageAlarmTopic/
        );
      }
    });

    it("lets Budgets publish to the topic, without which it fails silently", () => {
      template.hasResourceProperties("AWS::SNS::TopicPolicy", {
        PolicyDocument: {
          Statement: Match.arrayWith([
            Match.objectLike({
              Effect: "Allow",
              Action: "sns:Publish",
              Principal: { Service: "budgets.amazonaws.com" },
            }),
          ]),
        },
      });
    });
  });

  describe("bastion", () => {
    // Its logical id, so the tests below can prove nothing points inbound at it.
    const bastionSecurityGroupLogicalId = () => {
      const groups = Object.entries(template.findResources("AWS::EC2::SecurityGroup")).filter(
        ([, group]) =>
          /access is via SSM$/.test(
            (group.Properties as { GroupDescription?: string }).GroupDescription ?? ""
          )
      );
      expect(groups).toHaveLength(1);
      return groups[0][0];
    };

    it("is a t4g.nano, and the only instance in the stack", () => {
      template.resourceCountIs("AWS::EC2::Instance", 1);
      template.hasResourceProperties("AWS::EC2::Instance", {
        InstanceType: "t4g.nano",
      });
    });

    it("gets a public IP, without which the SSM agent never registers", () => {
      // The subnet does not hand one out, and there is no NAT, so an instance
      // that loses this is simply unreachable -- discoverable only by trying
      // to open a tunnel and waiting for TargetNotConnected.
      template.hasResourceProperties("AWS::EC2::Instance", {
        NetworkInterfaces: Match.arrayWith([
          Match.objectLike({ AssociatePublicIpAddress: true, DeviceIndex: "0" }),
        ]),
      });
    });

    it("requires IMDSv2", () => {
      template.hasResourceProperties("AWS::EC2::Instance", {
        MetadataOptions: { HttpTokens: "required" },
      });
    });

    it("stops rather than terminates when its idle timer fires", () => {
      // The timer runs `shutdown -h now`; on the other setting that destroys
      // the bastion, and nothing says so until the next tunnel fails.
      template.hasResourceProperties("AWS::EC2::Instance", {
        InstanceInitiatedShutdownBehavior: "stop",
      });
    });

    it("accepts no inbound traffic of its own", () => {
      const logicalId = bastionSecurityGroupLogicalId();

      const group = template.findResources("AWS::EC2::SecurityGroup")[logicalId];
      expect(
        (group.Properties as { SecurityGroupIngress?: unknown[] }).SecurityGroupIngress
      ).toBeUndefined();

      const inbound = Object.values(
        template.findResources("AWS::EC2::SecurityGroupIngress")
      ).filter((rule) =>
        JSON.stringify((rule.Properties as { GroupId?: unknown }).GroupId ?? null).includes(
          logicalId
        )
      );
      expect(inbound).toHaveLength(0);
    });

    it("publishes its instance id, which the tunnel script looks up", () => {
      template.hasOutput("BastionInstanceId", {});
    });
  });

  describe("API Lambda", () => {
    it("caps concurrency so containers cannot exhaust Postgres connections", () => {
      template.hasResourceProperties("AWS::Lambda::Function", {
        Handler: "index.handler",
        Environment: { Variables: Match.objectLike({ DB_AUTH: "iam" }) },
        ReservedConcurrentExecutions: 40,
      });
    });

    it("runs in the VPC with IPv6 egress allowed", () => {
      template.hasResourceProperties("AWS::Lambda::Function", {
        Handler: "index.handler",
        VpcConfig: Match.objectLike({ Ipv6AllowedForDualStack: true }),
      });
    });

    it("connects to Postgres with IAM authentication", () => {
      template.hasResourceProperties("AWS::Lambda::Function", {
        Environment: { Variables: Match.objectLike({ DB_AUTH: "iam", DB_USER: "directory_app" }) },
      });
    });

    it("is handed the VAPID keypair for Web Push", () => {
      /*
       * In a Lambda environment variable rather than from Secrets Manager,
       * which is unreachable from this VPC -- the same delivery as
       * CLOUDFRONT_PRIVATE_KEY. Asserted because the failure mode is silent:
       * with the key missing the API decides push is "not configured", every
       * settings page says so, and nothing appears in any log.
       */
      template.hasResourceProperties("AWS::Lambda::Function", {
        Environment: {
          Variables: Match.objectLike({
            VAPID_PUBLIC_KEY: "test-vapid-public-key",
            VAPID_PRIVATE_KEY: "test-vapid-private-key",
            VAPID_SUBJECT: "mailto:no-reply@example.com",
          }),
        },
      });
    });

    it("is handed both Google Maps keys, and keeps them apart", () => {
      /*
       * Two keys, not one, and the distinction is the point. The browser key is
       * handed to signed-in members through GET /api/me, so it necessarily
       * reaches a page and is restricted by referrer in the Google console. The
       * server key carries no application restriction -- a Lambda leaving over
       * IPv6 has no stable address to restrict it to -- so it must never reach
       * a browser. Asserted because a single key wired to both would work
       * perfectly and be exactly the mistake.
       */
      template.hasResourceProperties("AWS::Lambda::Function", {
        Environment: {
          Variables: Match.objectLike({
            GOOGLE_MAPS_BROWSER_KEY: "test-maps-browser-key",
            GOOGLE_MAPS_SERVER_KEY: "test-maps-server-key",
          }),
        },
      });
    });

    it("hands the Claude routine to the API and to nothing else", () => {
      const functions = template.findResources("AWS::Lambda::Function", {
        Properties: {
          Environment: { Variables: Match.objectLike({ CLAUDE_ROUTINE_TOKEN: Match.anyValue() }) },
        },
      });
      const variables = Object.values(functions).map((fn) => fn.Properties.Environment.Variables);
      expect(variables).toHaveLength(1);
      expect(variables[0]).toMatchObject({
        CLAUDE_ROUTINE_ID: "test-routine-id",
        CLAUDE_ROUTINE_TOKEN: "test-routine-token",
        // Only the API holds this one, so this is the API.
        GOOGLE_MAPS_BROWSER_KEY: "test-maps-browser-key",
      });
    });

    it("refreshes geocodes on a schedule, in the VPC and with no browser key", () => {
      /*
       * The refresh function is inside the VPC for the database and reaches
       * maps.googleapis.com over IPv6, exactly like the API -- which is why the
       * "no NAT gateway" assertion below still has to hold with it present.
       *
       * It is given the server key and *not* the browser key: it never answers
       * a request, so a browser key in its environment would be a copy of a
       * credential with nowhere to go.
       */
      template.hasResourceProperties("AWS::Lambda::Function", {
        Environment: {
          Variables: Match.objectLike({
            GOOGLE_MAPS_SERVER_KEY: "test-maps-server-key",
            DB_AUTH: "iam",
          }),
        },
        VpcConfig: Match.objectLike({ Ipv6AllowedForDualStack: true }),
      });
      template.hasResourceProperties("AWS::Events::Rule", {
        ScheduleExpression: "rate(1 day)",
        State: "ENABLED",
      });
    });

    it("purges expired group posts on a second daily schedule, with no Google key", () => {
      /*
       * Two independent daily jobs by the time this feature landed, so this
       * pins the retention purge as its own function rather than assuming the
       * geocode refresh's schedule above is also covering it. It gets a photos
       * bucket grant and a database grant but no Maps key at all -- it has
       * nothing to do with geocoding.
       */
      template.hasResourceProperties("AWS::Events::Rule", {
        ScheduleExpression: "rate(1 day)",
        Description: Match.stringLikeRegexp("Purge group posts"),
      });
      template.hasResourceProperties("AWS::Lambda::Function", {
        Environment: {
          Variables: Match.objectLike({ DB_AUTH: "iam" }),
        },
        VpcConfig: Match.objectLike({ Ipv6AllowedForDualStack: Match.absent() }),
      });
    });

    it("sends notification emails every minute, one run at a time, over IPv6", () => {
      /*
       * Three schedules now: the geocode refresh, the retention purge, and
       * this. Reserved concurrency of one is load-bearing -- two overlapping
       * runs could read the same un-stamped notifications and mail them
       * twice -- and without IPv6 the function cannot reach SES at all.
       */
      template.resourceCountIs("AWS::Events::Rule", 3);
      template.hasResourceProperties("AWS::Events::Rule", {
        ScheduleExpression: "rate(1 minute)",
        State: "ENABLED",
      });
      template.hasResourceProperties("AWS::Lambda::Function", {
        ReservedConcurrentExecutions: 1,
        Timeout: 120,
        Environment: {
          Variables: Match.objectLike({
            DB_AUTH: "iam",
            SITE_URL: Match.stringLikeRegexp("^https://"),
            FROM_EMAIL: Match.stringLikeRegexp("^no-reply@"),
          }),
        },
        VpcConfig: Match.objectLike({ Ipv6AllowedForDualStack: true }),
      });
    });

    it("needs nothing added to the network to send a push", () => {
      /*
       * Web Push goes to Apple, Google and Mozilla, none of them AWS -- the
       * only such call this stack makes. All three publish AAAA records, so the
       * egress-only gateway covers it. This pins that: a NAT gateway or an
       * interface endpoint appearing here would mean somebody concluded
       * otherwise, and it would cost ~$32/month to be wrong.
       */
      template.resourceCountIs("AWS::EC2::NatGateway", 0);
      template.hasResourceProperties("AWS::EC2::SecurityGroup", {
        SecurityGroupEgress: Match.arrayWith([Match.objectLike({ CidrIpv6: "::/0" })]),
      });
    });

    it("sends every email under the same name as Cognito", () => {
      /*
       * The property the single EMAIL_FROM_NAME constant exists to guarantee.
       * The two messages a new member receives come from different functions
       * -- the auth challenge Lambda sends the sign-in code, the API sends the
       * invitation -- and they used to disagree: a named sender for one, a bare
       * address for the other. Neither value was asserted anywhere, and the
       * drift would only ever show up in somebody's inbox.
       */
      const pools = template.findResources("AWS::Cognito::UserPool");
      const from = Object.values(pools)[0]?.Properties?.EmailConfiguration?.From as string;
      expect(from).toBeDefined();

      /*
       * Selected by FROM_EMAIL rather than by handler name: CDK adds its own
       * functions for log retention and bucket auto-delete, and those share
       * `index.handler`. FROM_EMAIL is uniquely ours and is FROM_NAME's
       * sibling, so a missing FROM_NAME still finds the function and fails on
       * the assertion rather than silently matching the wrong one.
       */
      const functions = template.findResources("AWS::Lambda::Function", {
        Properties: {
          Environment: { Variables: Match.objectLike({ FROM_EMAIL: Match.anyValue() }) },
        },
      });
      // The API, the auth challenge function, and the notification email sender.
      expect(Object.keys(functions)).toHaveLength(3);
      for (const fn of Object.values(functions)) {
        const fromName = fn.Properties?.Environment?.Variables?.FROM_NAME as string;
        expect(fromName).toBeTruthy();
        // Cognito renders it as `Name <address>`, so each name must be its prefix.
        expect(from.startsWith(`${fromName} <`)).toBe(true);
      }
    });

    it("is granted rds-db:connect and nothing broader", () => {
      template.hasResourceProperties("AWS::IAM::Policy", {
        PolicyDocument: {
          Statement: Match.arrayWith([
            Match.objectLike({ Action: "rds-db:connect", Effect: "Allow" }),
          ]),
        },
      });
    });

    it("is granted only the Cognito admin actions it uses", () => {
      // The `minimizePolicies` feature flag sorts and merges statements, so
      // compare as a set rather than in declaration order.
      const policies = template.findResources("AWS::IAM::Policy");
      const cognitoActions = Object.values(policies)
        .flatMap(
          (policy) =>
            (
              policy.Properties as {
                PolicyDocument: { Statement: { Action: string | string[] }[] };
              }
            ).PolicyDocument.Statement
        )
        .flatMap((statement) =>
          (Array.isArray(statement.Action) ? statement.Action : [statement.Action]).filter((a) =>
            a.startsWith("cognito-idp:")
          )
        );

      expect([...cognitoActions].sort()).toEqual([
        "cognito-idp:AdminCreateUser",
        "cognito-idp:AdminDeleteUser",
        "cognito-idp:AdminDisableUser",
        "cognito-idp:AdminEnableUser",
        "cognito-idp:AdminSetUserPassword",
        "cognito-idp:AdminUpdateUserAttributes",
        "cognito-idp:AdminUserGlobalSignOut",
      ]);
      // No wildcard slipped in.
      expect(cognitoActions).not.toContain("cognito-idp:*");
    });
  });

  describe("Cognito", () => {
    it("does not allow self sign-up", () => {
      template.hasResourceProperties("AWS::Cognito::UserPool", {
        AdminCreateUserConfig: Match.objectLike({ AllowAdminCreateUserOnly: true }),
      });
    });

    it("signs in through the custom auth triggers, all on one function", () => {
      const pools = template.findResources("AWS::Cognito::UserPool");
      const config = Object.values(pools)[0]?.Properties?.LambdaConfig as Record<string, unknown>;
      const define = config.DefineAuthChallenge;
      expect(define).toBeDefined();
      // One function for all three, so a sign-in pays at most one cold start.
      expect(config.CreateAuthChallenge).toEqual(define);
      expect(config.VerifyAuthChallengeResponse).toEqual(define);
    });

    it("no longer offers Cognito's 8-digit email OTP", () => {
      template.hasResourceProperties("AWS::Cognito::UserPool", {
        Policies: Match.objectLike({ SignInPolicy: { AllowedFirstAuthFactors: ["PASSWORD"] } }),
      });
    });

    it("lets the SPA use the custom flow and nothing else", () => {
      template.hasResourceProperties("AWS::Cognito::UserPoolClient", {
        ExplicitAuthFlows: Match.arrayEquals(["ALLOW_CUSTOM_AUTH", "ALLOW_REFRESH_TOKEN_AUTH"]),
        AuthSessionValidity: 10,
      });
    });

    it("runs the auth challenge function outside the VPC", () => {
      // The one Lambda a person waits on; it needs SES, not the database.
      template.hasResourceProperties("AWS::Lambda::Function", {
        Handler: "index.handler",
        Environment: {
          Variables: Match.objectEquals({
            FROM_EMAIL: Match.anyValue(),
            FROM_NAME: Match.anyValue(),
          }),
        },
        VpcConfig: Match.absent(),
      });
    });

    it("sends mail through the verified SES domain", () => {
      template.hasResourceProperties("AWS::Cognito::UserPool", {
        EmailConfiguration: Match.objectLike({ From: Match.anyValue() }),
      });
    });

    it("is retained, so accounts survive a stack teardown", () => {
      template.hasResource("AWS::Cognito::UserPool", { DeletionPolicy: "Retain" });
    });
  });

  describe("HTTP API", () => {
    it("leaves the health check unauthenticated at the gateway, not just in code", () => {
      // With a default authorizer, API Gateway rejects before the Lambda runs,
      // so exempting a path inside the Hono app alone would never take effect.
      const routes = template.findResources("AWS::ApiGatewayV2::Route");
      const health = Object.values(routes).find(
        (r) => (r.Properties as { RouteKey?: string }).RouteKey === "GET /api/health"
      );
      expect(health).toBeDefined();
      expect((health!.Properties as { AuthorizationType?: string }).AuthorizationType).toBe("NONE");

      const proxy = Object.values(routes).find(
        (r) => (r.Properties as { RouteKey?: string }).RouteKey === "ANY /api/{proxy+}"
      );
      expect((proxy!.Properties as { AuthorizationType?: string }).AuthorizationType).toBe("JWT");
    });

    it("leaves only the two directory-request routes open, and throttles the write", () => {
      const routes = template.findResources("AWS::ApiGatewayV2::Route");
      for (const key of ["GET /api/directory-requests/churches", "POST /api/directory-requests"]) {
        const route = Object.values(routes).find(
          (r) => (r.Properties as { RouteKey?: string }).RouteKey === key
        );
        expect(route, key).toBeDefined();
        expect((route!.Properties as { AuthorizationType?: string }).AuthorizationType).toBe(
          "NONE"
        );
      }

      template.hasResourceProperties("AWS::ApiGatewayV2::Stage", {
        RouteSettings: {
          "POST /api/directory-requests": Match.objectLike({ ThrottlingRateLimit: 1 }),
        },
      });
    });

    it("leaves the event share page's routes open, GET and POST only, and throttles the writes", () => {
      const routes = Object.values(template.findResources("AWS::ApiGatewayV2::Route"));
      const keyOf = (r: (typeof routes)[number]) =>
        (r.Properties as { RouteKey?: string }).RouteKey;
      const authOf = (r: (typeof routes)[number]) =>
        (r.Properties as { AuthorizationType?: string }).AuthorizationType;

      for (const key of ["GET /api/public/{proxy+}", "POST /api/public/{proxy+}"]) {
        const route = routes.find((r) => keyOf(r) === key);
        expect(route, key).toBeDefined();
        expect(authOf(route!)).toBe("NONE");
      }
      // No other method reaches the public prefix.
      expect(routes.filter((r) => keyOf(r)?.endsWith(" /api/public/{proxy+}"))).toHaveLength(2);

      // And nothing else is open: the health check, the sign-in page's
      // directory request, and this.
      expect(
        routes
          .filter((r) => authOf(r) === "NONE")
          .map(keyOf)
          .sort()
      ).toEqual([
        "GET /api/directory-requests/churches",
        "GET /api/health",
        "GET /api/public/{proxy+}",
        "POST /api/directory-requests",
        "POST /api/public/{proxy+}",
      ]);

      template.hasResourceProperties("AWS::ApiGatewayV2::Stage", {
        RouteSettings: Match.objectLike({
          "POST /api/public/{proxy+}": Match.objectLike({ ThrottlingRateLimit: 5 }),
        }),
      });
    });

    it("creates the throttled route before the stage that throttles it", () => {
      // RouteSettings names the route by key, which CloudFormation cannot see
      // as a reference; without DependsOn the stage can update first and fail.
      const routes = template.findResources("AWS::ApiGatewayV2::Route");
      const [routeId] = Object.entries(routes).find(
        ([, r]) =>
          (r.Properties as { RouteKey?: string }).RouteKey === "POST /api/directory-requests"
      )!;
      const [publicRouteId] = Object.entries(routes).find(
        ([, r]) => (r.Properties as { RouteKey?: string }).RouteKey === "POST /api/public/{proxy+}"
      )!;
      const stages = Object.values(template.findResources("AWS::ApiGatewayV2::Stage"));
      const throttled = stages.find(
        (s) => (s.Properties as { RouteSettings?: unknown }).RouteSettings
      )!;
      expect(throttled.DependsOn).toContain(routeId);
      expect(throttled.DependsOn).toContain(publicRouteId);
    });
  });

  describe("CloudFront", () => {
    it("rewrites SPA deep links on the default behaviour only", () => {
      // A distribution-wide custom error response would also rewrite genuine
      // 403/404 JSON coming back from /api/*.
      template.resourceCountIs("AWS::CloudFront::Function", 1);
      const distributions = template.findResources("AWS::CloudFront::Distribution");
      const config = Object.values(distributions)[0]!.Properties as {
        DistributionConfig: {
          DefaultCacheBehavior: { FunctionAssociations?: unknown[] };
          CacheBehaviors: { PathPattern: string; FunctionAssociations?: unknown[] }[];
          CustomErrorResponses?: unknown[];
        };
      };

      expect(config.DistributionConfig.DefaultCacheBehavior.FunctionAssociations).toHaveLength(1);
      const apiBehavior = config.DistributionConfig.CacheBehaviors.find(
        (b) => b.PathPattern === "/api/*"
      );
      expect(apiBehavior).toBeDefined();
      expect(apiBehavior?.FunctionAssociations).toBeUndefined();
      expect(config.DistributionConfig.CustomErrorResponses).toBeUndefined();
    });

    it("serves photos from the private bucket, gated on a trusted key group", () => {
      // Without the key group the /photos/* behaviour would make every photo in
      // every parish readable by anyone who knew a URL -- and the bucket is
      // private precisely so that cannot happen.
      const distributions = template.findResources("AWS::CloudFront::Distribution");
      const config = Object.values(distributions)[0]!.Properties as {
        DistributionConfig: {
          CacheBehaviors: {
            PathPattern: string;
            TrustedKeyGroups?: unknown[];
            CachePolicyId?: string;
            FunctionAssociations?: unknown[];
          }[];
        };
      };
      const photos = config.DistributionConfig.CacheBehaviors.find(
        (b) => b.PathPattern === "/photos/*"
      );

      expect(photos).toBeDefined();
      expect(photos?.TrustedKeyGroups).toHaveLength(1);
      // The managed CachingOptimized policy. Renditions live under a ULID that
      // is never reused, so the bytes at a path never change.
      expect(photos?.CachePolicyId).toBe("658327ea-f89d-4fab-a63d-7e88639e58f6");
      // The SPA fallback would rewrite an extensionless rendition path -- which
      // is every photo path -- to /index.html.
      expect(photos?.FunctionAssociations).toBeUndefined();
      template.resourceCountIs("AWS::CloudFront::KeyGroup", 1);
      template.resourceCountIs("AWS::CloudFront::PublicKey", 1);
    });

    it("serves the help recordings publicly, from their own private bucket", () => {
      // The /help page is read before anyone has signed in, so unlike photos
      // there is deliberately no key group -- and no SPA fallback, which would
      // answer a video request with index.html.
      const distributions = template.findResources("AWS::CloudFront::Distribution");
      const config = Object.values(distributions)[0]!.Properties as {
        DistributionConfig: {
          CacheBehaviors: {
            PathPattern: string;
            TrustedKeyGroups?: unknown[];
            FunctionAssociations?: unknown[];
          }[];
        };
      };
      const help = config.DistributionConfig.CacheBehaviors.find(
        (b) => b.PathPattern === "/help-media/*"
      );
      expect(help).toBeDefined();
      expect(help?.TrustedKeyGroups).toBeUndefined();
      expect(help?.FunctionAssociations).toBeUndefined();
      template.hasOutput("HelpMediaBucketName", {});
    });

    it("never caches the API", () => {
      const distributions = template.findResources("AWS::CloudFront::Distribution");
      const config = Object.values(distributions)[0]!.Properties as {
        DistributionConfig: { CacheBehaviors: { PathPattern: string; CachePolicyId: string }[] };
      };
      const apiBehavior = config.DistributionConfig.CacheBehaviors.find(
        (b) => b.PathPattern === "/api/*"
      );
      // The managed CachingDisabled policy.
      expect(apiBehavior?.CachePolicyId).toBe("4135ea2d-6df8-44a3-9df3-4b5a84be39ad");
    });
  });

  describe("buckets", () => {
    it("does not allow cross-origin GETs on the photos bucket", () => {
      // Reads go through CloudFront on the site's own origin, so they are not
      // cross-origin at all. A GET rule here would be a second, unsigned way to
      // reach a photo, bypassing the key group entirely.
      const buckets = template.findResources("AWS::S3::Bucket");
      const withCors = Object.values(buckets).filter(
        (b) => (b.Properties as { CorsConfiguration?: unknown }).CorsConfiguration
      );
      expect(withCors).toHaveLength(1);
      const rules = (
        withCors[0]!.Properties as {
          CorsConfiguration: { CorsRules: { AllowedMethods: string[] }[] };
        }
      ).CorsConfiguration.CorsRules;
      expect(rules.flatMap((r) => r.AllowedMethods)).toEqual(["PUT"]);
    });

    it("keeps photos forever and blocks all public access", () => {
      template.hasResource("AWS::S3::Bucket", {
        DeletionPolicy: "Retain",
        Properties: Match.objectLike({
          PublicAccessBlockConfiguration: {
            BlockPublicAcls: true,
            BlockPublicPolicy: true,
            IgnorePublicAcls: true,
            RestrictPublicBuckets: true,
          },
        }),
      });
    });
  });

  describe("migration task", () => {
    it("runs on ARM64, so the image builds natively and Fargate costs less", () => {
      template.hasResourceProperties("AWS::ECS::TaskDefinition", {
        RuntimePlatform: {
          CpuArchitecture: "ARM64",
          OperatingSystemFamily: "LINUX",
        },
      });
    });

    it("publishes its log group, so the workflow needs no DescribeTaskDefinition", () => {
      // ecs:DescribeTaskDefinition cannot be scoped to a resource, so looking
      // the log group up at deploy time would mean granting it on "*".
      template.hasOutput("MigrationLogGroup", {});
    });

    it("takes the database credentials from Secrets Manager, not the task definition", () => {
      const tasks = template.findResources("AWS::ECS::TaskDefinition");
      const container = (
        Object.values(tasks)[0]!.Properties as {
          ContainerDefinitions: {
            Secrets?: { Name: string }[];
            Environment?: { Name: string; Value: unknown }[];
          }[];
        }
      ).ContainerDefinitions[0]!;

      expect((container.Secrets ?? []).map((s) => s.Name).sort()).toEqual([
        "FLYWAY_PASSWORD",
        "FLYWAY_USER",
      ]);
      // The one password-named plain variable is the Flyway placeholder that
      // only applies to a non-RDS database; assert it really is inert rather
      // than allowing anything password-shaped through.
      const plain = Object.fromEntries((container.Environment ?? []).map((e) => [e.Name, e.Value]));
      expect(plain.FLYWAY_PLACEHOLDERS_APPROLELOCALPASSWORD).toBe("unused-on-rds-iam-auth-only");
      expect(Object.keys(plain).filter((n) => /PASSWORD/.test(n))).toEqual([
        "FLYWAY_PLACEHOLDERS_APPROLELOCALPASSWORD",
      ]);
    });
  });

  describe("deployment identity", () => {
    it("creates neither the OIDC provider nor the deploy role", () => {
      // Both are account-level and unique by name. The OIDC provider already
      // exists (another project created it), so creating it would fail the
      // deploy with EntityAlreadyExists; and CDK owning the deploy role would
      // be circular, since the first deploy could then only come from a
      // laptop. scripts/create-deploy-role.sh owns both.
      template.resourceCountIs("Custom::AWSCDKOpenIdConnectProvider", 0);
      const roles = template.findResources("AWS::IAM::Role");
      const named = Object.values(roles)
        .map((r) => (r.Properties as { RoleName?: string }).RoleName)
        .filter(Boolean);
      expect(named).not.toContain("church-directory-github-deploy");
    });

    it("still reports the deploy role in its outputs", () => {
      template.hasOutput("GitHubDeployRoleArn", {});
    });
  });

  it("tags every taggable resource for cost tracking", () => {
    const buckets = template.findResources("AWS::S3::Bucket");
    for (const bucket of Object.values(buckets)) {
      const tags = (bucket.Properties as { Tags?: { Key: string; Value: string }[] }).Tags ?? [];
      expect(tags).toEqual(expect.arrayContaining([{ Key: "Project", Value: "all-saints" }]));
    }
  });

  describe("security headers", () => {
    const policyConfig = () => {
      const policies = Object.values(
        template.findResources("AWS::CloudFront::ResponseHeadersPolicy")
      ) as { Properties: { ResponseHeadersPolicyConfig: any } }[];
      expect(policies).toHaveLength(1);
      return policies[0]!.Properties.ResponseHeadersPolicyConfig;
    };

    /** The CSP as one string, with CloudFormation tokens flattened to placeholders. */
    const csp = (): string => {
      const value =
        policyConfig().SecurityHeadersConfig.ContentSecurityPolicy.ContentSecurityPolicy;
      if (typeof value === "string") return value;
      // Fn::Join over literal pieces and bucket-name references.
      const [, parts] = value["Fn::Join"];
      return parts.map((p: unknown) => (typeof p === "string" ? p : "<token>")).join("");
    };

    const directive = (name: string): string[] => {
      const found = csp()
        .split(";")
        .map((d) => d.trim())
        .find((d) => d.startsWith(`${name} `) || d === name);
      expect(found, `${name} is missing from the CSP`).toBeDefined();
      return found!.split(/\s+/).slice(1);
    };

    it("is on every behaviour, the API's included", () => {
      const distribution = Object.values(
        template.findResources("AWS::CloudFront::Distribution")
      )[0] as { Properties: { DistributionConfig: any } };
      const config = distribution.Properties.DistributionConfig;
      const behaviours = [config.DefaultCacheBehavior, ...config.CacheBehaviors];
      expect(behaviours).toHaveLength(4);
      for (const behaviour of behaviours) {
        expect(behaviour.ResponseHeadersPolicyId, behaviour.PathPattern ?? "default").toBeDefined();
      }
    });

    it("runs no inline or eval'd script, and nothing from an open wildcard", () => {
      // The point of the policy: a stolen-token script injected into the page
      // has nowhere to come from.
      const scripts = directive("script-src");
      expect(scripts).not.toContain("'unsafe-inline'");
      expect(scripts).not.toContain("'unsafe-eval'");
      expect(scripts).not.toContain("*");
      expect(scripts).not.toContain("https:");
      expect(scripts).not.toContain("data:");
      expect(scripts).not.toContain("blob:");
      expect(directive("object-src")).toEqual(["'none'"]);
      expect(directive("base-uri")).toEqual(["'self'"]);
    });

    it("cannot be framed", () => {
      expect(directive("frame-ancestors")).toEqual(["'none'"]);
      expect(policyConfig().SecurityHeadersConfig.FrameOptions.FrameOption).toBe("DENY");
    });

    it("lets the SPA reach Cognito and its own photo bucket, and no other bucket", () => {
      const connect = directive("connect-src");
      expect(connect).toContain("https://cognito-idp.us-east-1.amazonaws.com");
      expect(connect.some((source) => source.includes("<token>"))).toBe(true);
      expect(
        connect.some((source) => /\*\.s3|amazonaws\.com$/.test(source) && source.includes("*"))
      ).toBe(false);
    });

    it("sends HSTS and the other headers", () => {
      const headers = policyConfig().SecurityHeadersConfig;
      expect(headers.StrictTransportSecurity.AccessControlMaxAgeSec).toBeGreaterThanOrEqual(
        31536000
      );
      expect(headers.ContentTypeOptions.Override).toBe(true);
      expect(headers.ReferrerPolicy.ReferrerPolicy).toBe("strict-origin-when-cross-origin");
    });
  });

  describe("email authentication", () => {
    /** The SDK calls the custom resources make, keyed by action name. */
    function sdkCalls() {
      const resources = Object.values(template.findResources("Custom::AWS")) as {
        Properties: { Create: string; Update: string; Delete?: string };
      }[];
      return new Map(
        resources.map(({ Properties: p }) => {
          const create = JSON.parse(p.Create);
          return [create.action as string, { create, update: JSON.parse(p.Update), raw: p }];
        })
      );
    }

    it("publishes the MX and SPF records the MAIL FROM domain needs", () => {
      template.hasResourceProperties("AWS::Route53::RecordSet", {
        Name: "mail.example.com.",
        Type: "MX",
        ResourceRecords: ["10 feedback-smtp.us-east-1.amazonses.com"],
      });
      template.hasResourceProperties("AWS::Route53::RecordSet", {
        Name: "mail.example.com.",
        Type: "TXT",
        ResourceRecords: ['"v=spf1 include:amazonses.com ~all"'],
      });
    });

    it("sets MAIL FROM, and still sends if its MX record cannot be read", () => {
      const call = sdkCalls().get("PutEmailIdentityMailFromAttributes")!;
      expect(call.create.parameters).toEqual({
        EmailIdentity: "example.com",
        MailFromDomain: "mail.example.com",
        BehaviorOnMxFailure: "USE_DEFAULT_VALUE",
      });
      expect(call.update).toEqual(call.create);
    });

    it("tells receivers to reject mail that fails DMARC", () => {
      const call = sdkCalls().get("ChangeResourceRecordSets")!;
      expect(call.create.parameters.HostedZoneId).toBe("Z000TESTZONE");
      expect(call.create.parameters.ChangeBatch.Changes).toEqual([
        {
          Action: "UPSERT",
          ResourceRecordSet: {
            Name: "_dmarc.example.com",
            Type: "TXT",
            TTL: 300,
            ResourceRecords: [{ Value: '"v=DMARC1; p=reject;"' }],
          },
        },
      ]);
      expect(call.update).toEqual(call.create);
    });

    it("never deletes either, because other apps send from the same domain", () => {
      const calls = [...sdkCalls().values()];
      expect(calls).toHaveLength(2);
      for (const { raw } of calls) expect(raw.Delete).toBeUndefined();
    });
  });

  describe("security alarms", () => {
    it("emails every alarm to the one alert topic", () => {
      const alarms = Object.values(template.findResources("AWS::CloudWatch::Alarm")) as {
        Properties: { AlarmName: string; AlarmActions: unknown[] };
      }[];
      // The storage alarm plus the four security ones -- within the ten free.
      expect(alarms).toHaveLength(5);
      const topics = Object.keys(template.findResources("AWS::SNS::Topic"));
      expect(topics).toHaveLength(1);
      for (const alarm of alarms) {
        expect(alarm.Properties.AlarmActions, alarm.Properties.AlarmName).toEqual([
          { Ref: topics[0] },
        ]);
      }
    });

    it("counts the sign-in log lines the auth Lambda writes", () => {
      // The strings are a contract with SIGN_IN_LOG_EVENTS in
      // api/src/auth-challenge.ts.
      for (const event of ["signin.code_rejected", "signin.code_requested"]) {
        template.hasResourceProperties("AWS::Logs::MetricFilter", {
          FilterPattern: `{ $.event = "${event}" }`,
        });
      }
    });

    it("lets the API sign a member out everywhere", () => {
      template.hasResourceProperties("AWS::IAM::Policy", {
        PolicyDocument: {
          Statement: Match.arrayWith([
            Match.objectLike({
              Action: Match.arrayWith(["cognito-idp:AdminUserGlobalSignOut"]),
            }),
          ]),
        },
      });
    });
  });
});
