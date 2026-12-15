#!/usr/bin/env bash
# One-time Azure setup for the Kidlin ProductGap clean room.
# Run it yourself in Azure Cloud Shell (Bash), signed in as an Owner of the subscription:
#   curl -fsSL https://raw.githubusercontent.com/steffenbuenau/kidlin-productgap/main/infra/azure-setup.sh -o setup.sh
#   less setup.sh        # read it first
#   bash setup.sh <subscription-id>
#
# It creates, in North Europe (West Europe does not accept new subscriptions):
#   - resource group rg-kidlin-productgap
#   - a user-assigned identity that GitHub Actions uses to deploy (OIDC, no stored password),
#     trusted only for pushes to main of steffenbuenau/kidlin-productgap
#   - a user-assigned identity for the confidential container itself
#   - a Key Vault (Premium, needed for attested secure key release)
# and grants each identity only what it needs on that resource group.
# Nothing here costs money until a container runs, except Key Vault keys (cents per month).
set -euo pipefail

SUB="${1:?Usage: bash setup.sh <subscription-id>}"
LOCATION="${LOCATION:-northeurope}"
RG="rg-kidlin-productgap"
REPO="steffenbuenau/kidlin-productgap"
DEPLOY_ID="id-kidlin-deploy"
APP_ID="id-kidlin-cleanroom"
KV="kv-kidlin-$(echo -n "$SUB" | sha256sum | cut -c1-8)"

az account set --subscription "$SUB"
TENANT="$(az account show --query tenantId -o tsv)"

echo "Registering resource providers (takes a minute the first time)..."
for ns in Microsoft.ContainerInstance Microsoft.KeyVault Microsoft.ManagedIdentity Microsoft.Attestation; do
  az provider register --namespace "$ns" --wait >/dev/null
done

echo "Creating resource group $RG in $LOCATION..."
az group create -n "$RG" -l "$LOCATION" -o none
RG_ID="$(az group show -n "$RG" --query id -o tsv)"

echo "Creating identities..."
az identity create -g "$RG" -n "$DEPLOY_ID" -l "$LOCATION" -o none
az identity create -g "$RG" -n "$APP_ID" -l "$LOCATION" -o none
DEPLOY_CLIENT="$(az identity show -g "$RG" -n "$DEPLOY_ID" --query clientId -o tsv)"
DEPLOY_PRINCIPAL="$(az identity show -g "$RG" -n "$DEPLOY_ID" --query principalId -o tsv)"
APP_PRINCIPAL="$(az identity show -g "$RG" -n "$APP_ID" --query principalId -o tsv)"

echo "Trusting GitHub Actions on $REPO (main branch only)..."
az identity federated-credential create -g "$RG" --identity-name "$DEPLOY_ID" -n github-main \
  --issuer https://token.actions.githubusercontent.com \
  --subject "repo:$REPO:ref:refs/heads/main" \
  --audiences api://AzureADTokenExchange -o none 2>/dev/null || echo "  (federated credential already exists)"
# GitHub now presents an ID-based subject (repo:owner@ownerId/repo@repoId:ref:...).
# Trust that form too; the IDs are those of steffenbuenau/kidlin-productgap.
az identity federated-credential create -g "$RG" --identity-name "$DEPLOY_ID" -n github-main-ids \
  --issuer https://token.actions.githubusercontent.com \
  --subject "repo:steffenbuenau@10963976/kidlin-productgap@1497774008:ref:refs/heads/main" \
  --audiences api://AzureADTokenExchange -o none 2>/dev/null || echo "  (ID-based federated credential already exists)"

echo "Creating Key Vault $KV (Premium, RBAC)..."
if ! az keyvault show -n "$KV" -o none 2>/dev/null; then
  az keyvault create -n "$KV" -g "$RG" -l "$LOCATION" --sku premium \
    --enable-rbac-authorization true --enable-purge-protection true -o none
fi
KV_ID="$(az keyvault show -n "$KV" --query id -o tsv)"

echo "Assigning roles..."
sleep 20 # let the new identities propagate
assign() { az role assignment create --assignee-object-id "$1" --assignee-principal-type ServicePrincipal --role "$2" --scope "$3" -o none 2>/dev/null || true; }
assign "$DEPLOY_PRINCIPAL" "Contributor" "$RG_ID"
assign "$DEPLOY_PRINCIPAL" "Key Vault Crypto Officer" "$KV_ID"
assign "$DEPLOY_PRINCIPAL" "Managed Identity Operator" "$RG_ID"
assign "$APP_PRINCIPAL" "Key Vault Crypto Service Release User" "$KV_ID"

cat <<OUT

Done. Add these three values in GitHub as repository VARIABLES (not secrets, they are not sensitive):
https://github.com/$REPO/settings/variables/actions

  AZURE_TENANT_ID        $TENANT
  AZURE_SUBSCRIPTION_ID  $SUB
  AZURE_CLIENT_ID        $DEPLOY_CLIENT

Also created: resource group $RG, Key Vault $KV, container identity $APP_ID.
Next: set a budget alert in the portal (Cost Management > Budgets) on $RG.
OUT
