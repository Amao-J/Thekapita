import django.db.models.deletion
from django.db import migrations, models


class Migration(migrations.Migration):

    dependencies = [
        ('marketplace', '0003_category_video_file_product_video_file_and_more'),
    ]

    operations = [
        migrations.CreateModel(
            name='SizeChart',
            fields=[
                ('id', models.BigAutoField(auto_created=True, primary_key=True, serialize=False, verbose_name='ID')),
                ('created_at', models.DateTimeField(auto_now_add=True)),
                ('updated_at', models.DateTimeField(auto_now=True)),
                ('name', models.CharField(max_length=120, unique=True)),
                ('note', models.CharField(blank=True, help_text="Shown under the table, e.g. 'Measurements in cm. Size up if between sizes.'", max_length=300)),
                ('table', models.TextField(help_text='One row per line, cells separated by | . The first line is the column headings. Example:\nSize | Chest (cm) | Waist (cm)\nS | 88 | 74\nM | 96 | 82')),
            ],
            options={'ordering': ['name']},
        ),
        migrations.AddField(
            model_name='product',
            name='size_chart',
            field=models.ForeignKey(blank=True, help_text='For clothing, shoes and anything sold by size. Shown on the product page.', null=True, on_delete=django.db.models.deletion.SET_NULL, related_name='products', to='marketplace.sizechart'),
        ),
        migrations.CreateModel(
            name='ProductAttribute',
            fields=[
                ('id', models.BigAutoField(auto_created=True, primary_key=True, serialize=False, verbose_name='ID')),
                ('name', models.CharField(help_text='For example: Size, Colour, Storage.', max_length=40)),
                ('values', models.CharField(help_text='The choices, separated by commas. For example: S, M, L, XL.', max_length=600)),
                ('order', models.PositiveSmallIntegerField(default=0, help_text='Lower = shown first.')),
                ('product', models.ForeignKey(on_delete=django.db.models.deletion.CASCADE, related_name='attributes', to='marketplace.product')),
            ],
            options={'ordering': ['order', 'id']},
        ),
        migrations.AddConstraint(
            model_name='productattribute',
            constraint=models.UniqueConstraint(fields=('product', 'name'), name='uniq_product_attribute_name'),
        ),
        migrations.AddField(
            model_name='orderitem',
            name='options',
            field=models.JSONField(blank=True, default=dict, help_text="What the buyer chose, e.g. {'Size': 'M'}."),
        ),
    ]
