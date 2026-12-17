<template>
  <div class="space-y-6">
    <div class="space-y-2">
      <SkeletonText :lines="1" class="w-40" label="Loading reporting window" />
      <div class="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <SkeletonStat
          v-for="label in [
            'Spend',
            'Conversions',
            'Cost per conversion',
            'Impressions',
          ]"
          :key="label"
          :label="'Loading ' + label.toLowerCase()"
        />
      </div>
    </div>
    <GFrame inner-class="min-w-0 space-y-2 p-4 sm:p-6">
      <h2 class="text-lg font-semibold">Spend and conversions</h2>
      <SkeletonChart label="Loading spend and conversions" />
    </GFrame>
    <GFrame inner-class="space-y-4 p-4 sm:p-6">
      <h2 class="text-lg font-semibold">Campaign health</h2>
      <GaListSkeleton :rows="3" label="Loading campaign health" />
    </GFrame>
    <GFrame inner-class="space-y-3 p-4 sm:p-6">
      <h2 class="text-lg font-semibold">Campaign scoreboard</h2>
      <SkeletonTable
        :columns="4"
        :rows="3"
        :widths="['75%', '60%', '65%', '60%']"
        label="Loading campaign scoreboard"
      />
    </GFrame>
  </div>
</template>
